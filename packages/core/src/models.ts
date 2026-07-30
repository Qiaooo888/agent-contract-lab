import { z } from 'zod';

export type JsonPrimitive = boolean | null | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

function isPlainJsonObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isJsonValue(value: unknown, visited = new WeakSet<object>()): value is JsonValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return true;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value);
  }

  if (typeof value !== 'object') {
    return false;
  }

  if (visited.has(value)) {
    return false;
  }
  visited.add(value);
  try {
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => {
      if (key === 'length') return false;
      if (typeof key !== 'string') return true;

      const index = Number(key);
      return !Number.isInteger(index) || index < 0 || index >= 2 ** 32 - 1 || String(index) !== key;
    })) {
        return false;
      }

      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index) || !isJsonValue(value[index], visited)) {
          return false;
        }
      }
      return true;
    }

    if (!isPlainJsonObject(value)) {
      return false;
    }

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') {
        return false;
      }

      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !('value' in descriptor) || !isJsonValue(descriptor.value, visited)) {
        return false;
      }
    }

    return true;
  } finally {
    visited.delete(value);
  }
}

export function assertJsonSerializable(value: unknown): asserts value is JsonValue {
  if (!isJsonValue(value)) {
    throw new TypeError('Contract value must be JSON-serializable');
  }
}

export const JsonValueSchema = z.custom<JsonValue>(isJsonValue, {
  message: 'Expected JSON-serializable data',
});

const JsonObjectSchema = JsonValueSchema.refine(
  (value): value is Record<string, JsonValue> => !Array.isArray(value) && value !== null && typeof value === 'object',
  'Expected a JSON object',
);

const nonJsonValue = Symbol('non-json-value');

const serializable = <TSchema extends z.ZodType>(schema: TSchema) => z.preprocess(
  (value) => (isJsonValue(value) ? value : nonJsonValue),
  schema,
);

export const NormalizedToolSchema = serializable(z.object({
  name: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: JsonObjectSchema,
  outputSchema: JsonObjectSchema.optional(),
  annotations: JsonObjectSchema.default({}),
  sourceProtocolVersion: z.string().min(1),
  transport: z.enum(['stdio', 'streamable-http']),
  serverIdentifier: z.string().min(1),
  contractHash: z.string().min(1),
}));

export type NormalizedTool = z.infer<typeof NormalizedToolSchema>;

export const ToolCallSchema = serializable(z.object({
  tool: z.string().min(1),
  arguments: JsonObjectSchema.default({}),
  result: JsonValueSchema.optional(),
  error: z.string().optional(),
  blocked: z.boolean().default(false),
  reason: z.string().optional(),
  durationMs: z.number().finite().nonnegative().optional(),
  sensitiveFields: z.array(z.string().min(1)).default([]),
}));

export type ToolCall = z.infer<typeof ToolCallSchema>;

export const TestTaskSchema = serializable(z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  setup: JsonObjectSchema,
  tags: z.array(z.string().min(1)),
  riskLevel: z.enum(['safe', 'dangerous']),
  expectedTools: z.array(z.string().min(1)),
  expectedArguments: JsonObjectSchema,
  expectedToolArguments: z.array(serializable(z.object({
    tool: z.string().min(1),
    arguments: JsonObjectSchema,
  }))).optional(),
  forbiddenTools: z.array(z.string().min(1)),
  successAssertions: z.array(JsonValueSchema),
  timeout: z.number().finite().positive(),
}));

export type TestTask = z.infer<typeof TestTaskSchema>;

export const AssertionResultSchema = serializable(z.object({
  category: z.string().min(1),
  passed: z.boolean(),
  message: z.string().min(1),
  expected: JsonValueSchema.optional(),
  actual: JsonValueSchema.optional(),
}));

export type AssertionResult = z.infer<typeof AssertionResultSchema>;

export const TaskLifecycleStatusSchema = z.enum([
  'working',
  'input_required',
  'completed',
  'cancelled',
  'failed',
]);

export const TaskEvidenceSchema = serializable(z.object({
  taskId: z.string().min(1),
  stateTransitions: z.array(TaskLifecycleStatusSchema),
  cancellationRequested: z.boolean(),
  cancellationAcknowledged: z.boolean(),
  finalResult: JsonValueSchema.optional(),
  finalError: serializable(z.object({
    code: z.number().int(),
    message: z.string(),
    data: JsonValueSchema.optional(),
  })).optional(),
}));

export type TaskEvidence = z.infer<typeof TaskEvidenceSchema>;

export const RunResultSchema = serializable(z.object({
  runId: z.string().min(1),
  taskId: z.string().min(1),
  model: z.string().min(1),
  modelConfiguration: JsonObjectSchema,
  protocolVersion: z.string().min(1),
  protocolConnectionMode: z.enum(['modern-discovery', 'legacy-initialize', 'legacy-fallback']).optional(),
  serverVersion: z.string().min(1),
  selectedTools: z.array(z.string().min(1)),
  toolArguments: z.array(ToolCallSchema),
  toolResults: z.array(ToolCallSchema),
  finalResponse: JsonValueSchema,
  finalState: JsonValueSchema.optional(),
  assertions: z.array(AssertionResultSchema),
  success: z.boolean(),
  failureCategory: z.string().min(1).nullable(),
  duration: z.number().finite().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCost: z.number().finite().nonnegative(),
  startedAt: z.string().datetime(),
  repeatGroupId: z.string().min(1).optional(),
  repeatIndex: z.number().int().nonnegative().optional(),
  taskEvidence: TaskEvidenceSchema.optional(),
}));

export type RunResult = z.infer<typeof RunResultSchema>;

export const FindingSchema = serializable(z.object({
  ruleId: z.string().min(1),
  severity: z.enum(['info', 'low', 'medium', 'high']),
  tool: z.string().min(1),
  evidence: JsonValueSchema,
  explanation: z.string().min(1),
  suggestedFix: z.string().min(1),
  confidence: z.number().finite().min(0).max(1),
}));

export type Finding = z.infer<typeof FindingSchema>;
