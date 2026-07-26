import { randomUUID } from 'node:crypto';
import {
  RunResultSchema,
  TestTaskSchema,
  ToolCallSchema,
  assertJsonSerializable,
  type JsonValue,
  type NormalizedTool,
  type RunResult,
  type TestTask,
  type ToolCall,
} from '@acl/core';
import { ModelPlanSchema, type ModelAdapter } from './models.js';
import { classifyDangerous, isLocalFixture } from './safety.js';

export interface ToolAdapter {
  callTool(name: string, args?: Record<string, unknown>): Promise<unknown>;
}

export interface RunnerOptions {
  tools: NormalizedTool[];
  modelAdapter: ModelAdapter;
  toolAdapter: ToolAdapter;
  simulation?: boolean;
  maxToolCalls?: number;
  protocolVersion?: string;
  serverVersion?: string;
}

class TaskTimeoutError extends Error {
  constructor() {
    super('Task timed out');
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function beforeDeadline<T>(operation: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new TaskTimeoutError();
  }
  let timeout: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new TaskTimeoutError()), remaining);
    timeout.unref();
  });
  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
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
    const plan = ModelPlanSchema.parse(await beforeDeadline(
      options.modelAdapter.plan({ task, tools: options.tools }),
      deadline,
    ));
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
      if (classifyDangerous(normalizedTool) && !(options.simulation === true && isLocalFixture(normalizedTool))) {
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
        const rawResult = await beforeDeadline(
          options.toolAdapter.callTool(call.tool, call.arguments),
          deadline,
        );
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          result: safeJson(rawResult, `Result from ${call.tool}`),
          durationMs: Math.max(0, Date.now() - callStarted),
        }));
      } catch (error) {
        const timedOut = error instanceof TaskTimeoutError;
        failureCategory = timedOut ? 'timeout' : 'tool-error';
        toolResults.push(ToolCallSchema.parse({
          ...argumentCall,
          error: timedOut ? 'Task timed out' : errorMessage(error),
          reason: timedOut ? 'timeout' : 'tool-error',
          durationMs: Math.max(0, Date.now() - callStarted),
        }));
        break;
      }
    }
  } catch (error) {
    const timedOut = error instanceof TaskTimeoutError;
    failureCategory = timedOut ? 'timeout' : 'model-error';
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
  for (let index = 0; index < repeatCount; index += 1) {
    runs.push(await runTask(task, options));
  }
  return runs;
}
