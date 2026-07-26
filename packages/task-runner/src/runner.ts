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
}

export interface ToolAdapter {
  callTool(name: string, args: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown>;
  readonly localFixtureSimulation?: LocalFixtureSimulationCapability;
  resetTask?(setup: Record<string, JsonValue>, context: { signal: AbortSignal }): Promise<void>;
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
}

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
  return adapter.close?.() ?? Promise.resolve();
}

function safeJson(value: unknown, context: string): JsonValue {
  try {
    assertJsonSerializable(value);
    return value;
  } catch {
    throw new TypeError(`${context} was not JSON-serializable`);
  }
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
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCost = 0;
  let failureCategory: string | null = null;

  try {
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

    for (const call of plan.toolCalls) {
      const argumentCall = ToolCallSchema.parse({
        tool: call.tool,
        arguments: call.arguments,
        sensitiveFields: call.sensitiveFields ?? [],
      });
      toolArguments.push(argumentCall);
      const normalizedTool = toolsByName.get(call.tool);
      if (!normalizedTool) {
        failureCategory = 'unknown-tool';
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          error: `Model selected unavailable tool ${JSON.stringify(call.tool)}`,
          reason: 'unknown-tool',
        }));
        break;
      }
      const dangerous = classifyDangerous(normalizedTool);
      const simulationCapability = options.toolAdapter.localFixtureSimulation;
      if (dangerous && !(options.simulation === true && simulationCapability?.provenance === 'trusted-local-fixture')) {
          failureCategory = 'dangerous-tool';
          toolResults.push(ToolCallSchema.parse({
            ...argumentCall,
            blocked: true,
            reason: 'dangerous-tool',
          }));
          break;
        }

      const callStarted = Date.now();
      try {
        const stateBefore = dangerous ? safeJson(await beforeDeadline(
          (signal) => simulationCapability!.snapshotState({ signal }),
          deadline,
        ), 'Local fixture state before simulation') : undefined;
        let rawResult: unknown;
        let callError: unknown;
        try {
          rawResult = await beforeDeadline(
            (signal) => dangerous
              ? simulationCapability!.interceptTool(call.tool, call.arguments, { signal })
              : options.toolAdapter.callTool(call.tool, call.arguments, { signal }),
            deadline,
            dangerous ? undefined : (reason) => terminateToolAdapter(options.toolAdapter, reason),
          );
        } catch (error) {
          callError = error;
        } finally {
          if (dangerous) {
            try {
              const stateAfter = safeJson(
                await simulationCapability!.snapshotState({ signal: new AbortController().signal }),
                'Local fixture state after simulation',
              );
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
  const policy = options.modelAdapter.costPolicy;
  let remainingCost = policy?.kind === 'metered'
    ? Math.min(options.costBudget ?? policy.cap, policy.cap)
    : undefined;
  for (let index = 0; index < repeatCount; index += 1) {
    const run = await runTask(task, {
      ...options,
      costBudget: remainingCost,
      requireReset: repeatCount > 1,
    });
    runs.push(run);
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
