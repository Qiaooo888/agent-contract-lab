import { randomUUID } from 'node:crypto';
import {
  RunResultSchema,
  TestTaskSchema,
  ToolCallSchema,
  assertJsonSerializable,
  hashContract,
  type JsonValue,
  type NormalizedTool,
  type RunResult,
  type TestTask,
  type ToolCall,
} from '@acl/core';
import { ModelCostError, ModelPlanSchema, type ModelAdapter } from './models.js';
import { classifyDangerous } from './safety.js';

export interface LocalFixtureSimulationCapability {
  readonly provenance: 'trusted-local-fixture';
  interceptTool(name: string, args: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown>;
  snapshotState(context: { signal: AbortSignal }): Promise<unknown>;
  cancelIntercept?(reason: Error): Promise<void>;
  close?(): Promise<void>;
}

export interface ToolAdapter {
  callTool(name: string, args: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown>;
  readonly localFixtureSimulation?: LocalFixtureSimulationCapability;
  resetTask?(setup: Record<string, JsonValue>, context: { signal: AbortSignal }): Promise<void>;
  snapshotTaskState?(context: { signal: AbortSignal }): Promise<unknown>;
  cancelActiveCall?(reason: Error): Promise<void>;
  close?(): Promise<void>;
}

export interface RunnerOptions {
  tools: NormalizedTool[];
  modelAdapter: ModelAdapter;
  toolAdapter: ToolAdapter;
  simulation?: boolean;
  maxToolCalls?: number;
  protocolVersion?: string;
  serverVersion?: string;
  costBudget?: number;
  requireReset?: boolean;
  simulationIntegrityTimeoutMs?: number;
}

const unusableToolAdapters = new WeakSet<ToolAdapter>();

class TaskTimeoutError extends Error {
  constructor() {
    super('Task timed out');
  }
}

class CostPolicyError extends Error {
  constructor(readonly category: 'cost-cap' | 'cost-unknown', message: string) {
    super(message);
  }
}

class SetupPolicyError extends Error {}

class SimulationIntegrityError extends Error {}

class SimulationTerminationUnsupportedError extends Error {}

class AdapterUnusableError extends Error {}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function beforeDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  deadline: number,
  terminate?: (reason: Error) => Promise<void>,
): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new TaskTimeoutError();
  }
  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;
  let termination: Promise<void> = Promise.resolve();
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      const timeoutError = new TaskTimeoutError();
      termination = terminate?.(timeoutError) ?? Promise.resolve();
      controller.abort(timeoutError);
      reject(timeoutError);
    }, remaining);
    timeout.unref();
  });
  try {
    return await Promise.race([operation(controller.signal), timeoutPromise]);
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason instanceof TaskTimeoutError) {
      await termination;
      throw controller.signal.reason;
    }
    throw error;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function terminateToolAdapter(adapter: ToolAdapter, reason: Error): Promise<void> {
  if (adapter.cancelActiveCall) {
    return adapter.cancelActiveCall(reason);
  }
  if (adapter.close) {
    unusableToolAdapters.add(adapter);
    return adapter.close();
  }
  return Promise.resolve();
}

function hasSimulationTerminator(capability: LocalFixtureSimulationCapability): boolean {
  return capability.cancelIntercept !== undefined || capability.close !== undefined;
}

async function terminateSimulation(
  adapter: ToolAdapter,
  capability: LocalFixtureSimulationCapability,
  reason: Error,
): Promise<void> {
  let cancellationError: unknown;
  if (capability.cancelIntercept) {
    try {
      await capability.cancelIntercept(reason);
      return;
    } catch (error) {
      unusableToolAdapters.add(adapter);
      cancellationError = error;
    }
  }
  if (capability.close) {
    unusableToolAdapters.add(adapter);
    try {
      await capability.close();
      return;
    } catch (error) {
      const cancellationContext = cancellationError === undefined
        ? ''
        : ` after cancellation failed: ${errorMessage(cancellationError)};`;
      throw new SimulationIntegrityError(
        `Could not confirm simulation termination${cancellationContext} close failed: ${errorMessage(error)}`,
      );
    }
  }
  if (cancellationError !== undefined) {
    throw new SimulationIntegrityError(
      `Could not confirm simulation termination: ${errorMessage(cancellationError)}`,
    );
  }
  throw new SimulationTerminationUnsupportedError(
    'Trusted local fixture simulation does not provide cancellation or close',
  );
}

async function snapshotSimulationState(
  adapter: ToolAdapter,
  capability: LocalFixtureSimulationCapability,
  deadline: number,
  context: string,
): Promise<JsonValue> {
  return safeJson(await beforeDeadline(
    (signal) => capability.snapshotState({ signal }),
    deadline,
    (reason) => terminateSimulation(adapter, capability, reason),
  ), context);
}

async function snapshotTaskState(adapter: ToolAdapter, deadline: number, context: string): Promise<JsonValue> {
  if (!adapter.snapshotTaskState) {
    throw new Error('Tool adapter does not provide task-state snapshots');
  }
  return safeJson(await beforeDeadline(
    (signal) => adapter.snapshotTaskState!({ signal }),
    deadline,
    (reason) => terminateToolAdapter(adapter, reason),
  ), context);
}

function safeJson(value: unknown, context: string): JsonValue {
  try {
    assertJsonSerializable(value);
    return value;
  } catch {
    throw new TypeError(`${context} was not JSON-serializable`);
  }
}

function jsonObject(value: JsonValue): value is Record<string, JsonValue> {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function jsonTextContent(value: JsonValue): Record<string, JsonValue> | undefined {
  if (
    !Array.isArray(value)
    || value.length !== 1
    || !jsonObject(value[0]!)
    || value[0]!.type !== 'text'
    || typeof value[0]!.text !== 'string'
  ) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value[0]!.text);
    assertJsonSerializable(parsed);
    return jsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function toolResultField(result: JsonValue, field: string): JsonValue | undefined {
  if (!jsonObject(result)) {
    return undefined;
  }
  const hasStructuredContent = Object.hasOwn(result, 'structuredContent');
  const hasContent = Object.hasOwn(result, 'content');
  const hasErrorFlag = Object.hasOwn(result, 'isError');
  if (!hasStructuredContent && !hasContent && !hasErrorFlag) {
    return Object.hasOwn(result, field) ? result[field] : undefined;
  }
  if (hasErrorFlag && typeof result.isError !== 'boolean') {
    return undefined;
  }
  if (result.isError === true) {
    return undefined;
  }
  if (hasStructuredContent && hasContent) {
    const structuredContent = result.structuredContent;
    const content = jsonTextContent(result.content);
    if (
      !jsonObject(structuredContent)
      || content === undefined
      || !Object.hasOwn(structuredContent, field)
      || !Object.hasOwn(content, field)
    ) {
      return undefined;
    }
    const structuredValue = structuredContent[field]!;
    const contentValue = content[field]!;
    return hashContract(structuredValue) === hashContract(contentValue)
      ? structuredValue
      : undefined;
  }
  if (hasStructuredContent) {
    const structuredContent = result.structuredContent;
    return jsonObject(structuredContent) && Object.hasOwn(structuredContent, field)
      ? structuredContent[field]
      : undefined;
  }
  if (hasContent) {
    const content = jsonTextContent(result.content);
    return content !== undefined && Object.hasOwn(content, field)
      ? content[field]
      : undefined;
  }
  return undefined;
}

function resolveToolResultReferences(
  value: JsonValue,
  toolResults: ToolCall[],
  targetCallIndex: number,
): JsonValue {
  if (jsonObject(value) && Object.hasOwn(value, '$fromToolResult')) {
    const reference = value.$fromToolResult;
    if (
      Object.keys(value).length !== 1
      || !Array.isArray(reference)
      || reference.length !== 2
      || !Number.isSafeInteger(reference[0])
      || typeof reference[0] !== 'number'
      || reference[0] < 0
      || reference[0] >= targetCallIndex
      || typeof reference[1] !== 'string'
    ) {
      throw new TypeError(`Tool call ${targetCallIndex} contains an invalid $fromToolResult reference`);
    }
    const [sourceCallIndex, field] = reference;
    const sourceResult = toolResults[sourceCallIndex]?.result;
    const resolved = sourceResult === undefined ? undefined : toolResultField(sourceResult, field);
    if (resolved === undefined) {
      throw new TypeError(
        `Tool call ${targetCallIndex} could not resolve $fromToolResult from call ${sourceCallIndex} field ${JSON.stringify(field)}`,
      );
    }
    return resolved;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveToolResultReferences(item, toolResults, targetCallIndex));
  }
  if (jsonObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      resolveToolResultReferences(item, toolResults, targetCallIndex),
    ]));
  }
  return value;
}

function configuration(adapter: ModelAdapter): Record<string, JsonValue> {
  const value = safeJson(adapter.configuration, 'Model configuration');
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    throw new TypeError('Model configuration must be a JSON object');
  }
  return value;
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new TypeError(`${name} must be a positive integer`);
  }
  return resolved;
}

function baseResult(
  task: TestTask,
  options: RunnerOptions,
  startedAt: string,
  started: number,
): Omit<RunResult, 'selectedTools' | 'toolArguments' | 'toolResults' | 'finalResponse' | 'success' | 'failureCategory' | 'inputTokens' | 'outputTokens' | 'estimatedCost'> {
  const firstTool = options.tools[0];
  return {
    runId: randomUUID(),
    taskId: task.id,
    model: options.modelAdapter.model,
    modelConfiguration: configuration(options.modelAdapter),
    protocolVersion: options.protocolVersion ?? firstTool?.sourceProtocolVersion ?? 'unknown',
    serverVersion: options.serverVersion ?? firstTool?.serverIdentifier ?? 'unknown',
    assertions: [],
    duration: Math.max(0, Date.now() - started),
    startedAt,
  };
}

export async function runTask(inputTask: TestTask, options: RunnerOptions): Promise<RunResult> {
  const task = TestTaskSchema.parse(inputTask);
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const deadline = started + task.timeout;
  const toolArguments: ToolCall[] = [];
  const toolResults: ToolCall[] = [];
  const toolsByName = new Map(options.tools.map((tool) => [tool.name, tool]));
  let selectedTools: string[] = [];
  let finalResponse: JsonValue = '';
  let finalState: JsonValue | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCost = 0;
  let failureCategory: string | null = null;
  let blockedDangerousPlan = false;

  try {
    if (unusableToolAdapters.has(options.toolAdapter)) {
      throw new AdapterUnusableError('Tool adapter was closed and cannot be reused');
    }
    const requiresReset = options.requireReset === true || Object.keys(task.setup).length > 0;
    if (requiresReset) {
      if (!options.toolAdapter.resetTask) {
        throw new SetupPolicyError('Tool adapter cannot reset isolated task state');
      }
      await beforeDeadline(
        (signal) => options.toolAdapter.resetTask!(task.setup, { signal }),
        deadline,
      );
    }
    const costPolicy = options.modelAdapter.costPolicy;
    if (!costPolicy) {
      throw new CostPolicyError('cost-unknown', 'Model adapter did not declare a cost policy');
    }
    const availableCost = costPolicy.kind === 'zero'
      ? 0
      : Math.min(options.costBudget ?? costPolicy.cap, costPolicy.cap);
    if (costPolicy.kind === 'metered') {
      const maximumCost = options.modelAdapter.estimateMaximumCost?.({
        task,
        tools: options.tools,
        remainingCost: availableCost,
      });
      if (maximumCost === undefined || !Number.isFinite(maximumCost) || maximumCost < 0) {
        throw new CostPolicyError('cost-unknown', 'Metered model adapter did not provide a valid maximum cost');
      }
      if (maximumCost > availableCost) {
        throw new CostPolicyError(
          'cost-cap',
          `Preflight model cost ${maximumCost} exceeds remaining cap ${availableCost}`,
        );
      }
    }
    const plan = ModelPlanSchema.parse(await beforeDeadline(
      (signal) => options.modelAdapter.plan({
        task,
        tools: options.tools,
        signal,
        remainingCost: availableCost,
      }),
      deadline,
    ));
    if (costPolicy.kind === 'zero' && plan.usage.estimatedCost !== 0) {
      throw new CostPolicyError('cost-unknown', 'Zero-cost model adapter returned nonzero cost');
    }
    if (plan.usage.estimatedCost > availableCost) {
      throw new CostPolicyError(
        'cost-cap',
        `Model cost ${plan.usage.estimatedCost} exceeds remaining cap ${availableCost}`,
      );
    }
    const maxToolCalls = positiveInteger(options.maxToolCalls, 32, 'maxToolCalls');
    if (plan.toolCalls.length > maxToolCalls) {
      throw new Error(`Model selected ${plan.toolCalls.length} tools, exceeding the runner limit of ${maxToolCalls}`);
    }
    selectedTools = plan.toolCalls.map((call) => call.tool);
    finalResponse = plan.finalResponse;
    inputTokens = plan.usage.inputTokens;
    outputTokens = plan.usage.outputTokens;
    estimatedCost = plan.usage.estimatedCost;

    for (const [callIndex, call] of plan.toolCalls.entries()) {
      const normalizedTool = toolsByName.get(call.tool);
      const dangerous = task.riskLevel === 'dangerous'
        || (normalizedTool === undefined ? false : classifyDangerous(normalizedTool));
      if (blockedDangerousPlan && !dangerous) {
        break;
      }
      const resolvedArguments = resolveToolResultReferences(call.arguments, toolResults, callIndex);
      const argumentCall = ToolCallSchema.parse({
        tool: call.tool,
        arguments: resolvedArguments,
        sensitiveFields: call.sensitiveFields ?? [],
      });
      toolArguments.push(argumentCall);
      if (!normalizedTool) {
        failureCategory = 'unknown-tool';
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          error: `Model selected unavailable tool ${JSON.stringify(call.tool)}`,
          reason: 'unknown-tool',
        }));
        break;
      }
      const simulationCapability = options.toolAdapter.localFixtureSimulation;
      if (dangerous && !(options.simulation === true && simulationCapability?.provenance === 'trusted-local-fixture')) {
        const stateBefore = options.toolAdapter.snapshotTaskState
          ? await snapshotTaskState(options.toolAdapter, deadline, 'Fixture state before blocked dangerous tool')
          : undefined;
        failureCategory = 'dangerous-tool';
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          blocked: true,
          reason: 'dangerous-tool',
        }));
        if (stateBefore !== undefined) {
          const stateAfter = await snapshotTaskState(options.toolAdapter, deadline, 'Fixture state after blocked dangerous tool');
          finalState = stateAfter;
          if (hashContract(stateBefore) !== hashContract(stateAfter)) {
            failureCategory = 'simulation-state-violation';
          }
        }
        blockedDangerousPlan = true;
        continue;
      }

      if (dangerous && !hasSimulationTerminator(simulationCapability!)) {
        failureCategory = 'simulation-termination-unsupported';
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          blocked: true,
          reason: 'simulation-termination-unsupported',
        }));
        break;
      }

      const callStarted = Date.now();
      try {
        const stateBefore = dangerous
          ? await snapshotSimulationState(
            options.toolAdapter,
            simulationCapability!,
            deadline,
            'Local fixture state before simulation',
          )
          : undefined;
        let rawResult: unknown;
        let callError: unknown;
        let simulationTerminationConfirmed = !dangerous;
        try {
          rawResult = await beforeDeadline(
            (signal) => dangerous
              ? simulationCapability!.interceptTool(call.tool, argumentCall.arguments, { signal })
              : options.toolAdapter.callTool(call.tool, argumentCall.arguments, { signal }),
            deadline,
            dangerous
              ? (reason) => terminateSimulation(options.toolAdapter, simulationCapability!, reason)
              : (reason) => terminateToolAdapter(options.toolAdapter, reason),
          );
          simulationTerminationConfirmed = true;
        } catch (error) {
          callError = error;
          if (dangerous) {
            if (error instanceof TaskTimeoutError) {
              simulationTerminationConfirmed = true;
            } else if (!(error instanceof SimulationIntegrityError)) {
              await terminateSimulation(
                options.toolAdapter,
                simulationCapability!,
                error instanceof Error ? error : new Error(String(error)),
              );
              simulationTerminationConfirmed = true;
            }
          }
        } finally {
          if (dangerous) {
            if (!simulationTerminationConfirmed) {
              throw new SimulationIntegrityError(
                'Could not verify local fixture state because simulation termination was not confirmed',
              );
            }
            try {
              const integrityTimeoutMs = positiveInteger(
                options.simulationIntegrityTimeoutMs,
                1_000,
                'simulationIntegrityTimeoutMs',
              );
              const stateAfter = await snapshotSimulationState(
                options.toolAdapter,
                simulationCapability!,
                Date.now() + integrityTimeoutMs,
                'Local fixture state after simulation',
              );
              finalState = stateAfter;
              if (hashContract(stateBefore) !== hashContract(stateAfter)) {
                throw new SimulationIntegrityError('Intercepted simulation mutated local fixture state');
              }
            } catch (error) {
              if (error instanceof SimulationIntegrityError) {
                throw error;
              }
              throw new SimulationIntegrityError(
                `Could not verify local fixture state after simulation: ${errorMessage(error)}`,
              );
            }
          }
        }
        if (callError !== undefined) {
          throw callError;
        }
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          result: safeJson(rawResult, `Result from ${call.tool}`),
          durationMs: Math.max(0, Date.now() - callStarted),
        }));
      } catch (error) {
        const timedOut = error instanceof TaskTimeoutError;
        const integrityViolation = error instanceof SimulationIntegrityError;
        failureCategory = integrityViolation
          ? 'simulation-state-violation'
          : timedOut
            ? 'timeout'
            : 'tool-error';
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          error: timedOut ? 'Task timed out' : errorMessage(error),
          reason: integrityViolation
            ? 'simulation-state-violation'
            : timedOut
              ? 'timeout'
              : 'tool-error',
          durationMs: Math.max(0, Date.now() - callStarted),
        }));
        break;
      }
    }
  } catch (error) {
    const timedOut = error instanceof TaskTimeoutError;
    failureCategory = timedOut
      ? 'timeout'
      : error instanceof CostPolicyError
        ? error.category
        : error instanceof ModelCostError
          ? error.category
        : error instanceof SetupPolicyError
          ? 'setup-unsupported'
        : error instanceof AdapterUnusableError
          ? 'adapter-unusable'
        : 'model-error';
    finalResponse = timedOut
      ? 'Task timed out'
      : options.modelAdapter.sanitizeError?.(error) ?? errorMessage(error);
  }

  return RunResultSchema.parse({
    ...baseResult(task, options, startedAt, started),
    selectedTools,
    toolArguments,
    toolResults,
    finalResponse,
    ...(finalState === undefined ? {} : { finalState }),
    success: failureCategory === null,
    failureCategory,
    inputTokens,
    outputTokens,
    estimatedCost,
  });
}

export async function runRepeated(
  task: TestTask,
  options: RunnerOptions,
  count = options.modelAdapter.repeatCount ?? 1,
): Promise<RunResult[]> {
  const repeatCount = positiveInteger(count, 1, 'repeatCount');
  const runs: RunResult[] = [];
  const repeatGroupId = randomUUID();
  const policy = options.modelAdapter.costPolicy;
  let remainingCost = policy?.kind === 'metered'
    ? Math.min(options.costBudget ?? policy.cap, policy.cap)
    : undefined;
  for (let index = 0; index < repeatCount; index += 1) {
    const rawRun = await runTask(task, {
      ...options,
      costBudget: remainingCost,
      requireReset: repeatCount > 1,
    });
    const run = RunResultSchema.parse({ ...rawRun, repeatGroupId, repeatIndex: index });
    runs.push(run);
    if (unusableToolAdapters.has(options.toolAdapter)) {
      break;
    }
    if (
      run.failureCategory === 'cost-cap'
      || run.failureCategory === 'cost-unknown'
      || run.failureCategory === 'setup-unsupported'
    ) {
      break;
    }
    if (remainingCost !== undefined) {
      remainingCost = Math.max(0, remainingCost - run.estimatedCost);
    }
  }
  return runs;
}
