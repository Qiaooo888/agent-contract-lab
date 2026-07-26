import {
  JsonValueSchema,
  assertJsonSerializable,
  type JsonValue,
  type NormalizedTool,
  type TestTask,
} from '@acl/core';
import { z } from 'zod';

const JsonObjectSchema = JsonValueSchema.refine(
  (value): value is Record<string, JsonValue> => value !== null && !Array.isArray(value) && typeof value === 'object',
  'Expected a JSON object',
);

export const ModelToolCallSchema = z.object({
  tool: z.string().min(1),
  arguments: JsonObjectSchema.default({}),
  sensitiveFields: z.array(z.string().min(1)).optional(),
});

export type ModelToolCall = z.infer<typeof ModelToolCallSchema>;

export const ModelPlanSchema = z.object({
  toolCalls: z.array(ModelToolCallSchema).default([]),
  finalResponse: JsonValueSchema.default(''),
  usage: z.object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    estimatedCost: z.number().finite().nonnegative(),
  }).default({ inputTokens: 0, outputTokens: 0, estimatedCost: 0 }),
});

export type ModelPlan = z.infer<typeof ModelPlanSchema>;

export interface ModelPlanInput {
  task: TestTask;
  tools: NormalizedTool[];
  signal: AbortSignal;
  remainingCost?: number;
}

export interface ModelCostInput {
  task: TestTask;
  tools: NormalizedTool[];
  remainingCost: number;
}

export type ModelCostPolicy =
  | { kind: 'zero' }
  | { kind: 'metered'; cap: number };

export class ModelCostError extends Error {
  constructor(readonly category: 'cost-cap' | 'cost-unknown', message: string) {
    super(message);
  }
}

export interface ModelAdapter {
  readonly name: string;
  readonly model: string;
  readonly configuration: Record<string, JsonValue>;
  readonly repeatCount?: number;
  readonly costPolicy?: ModelCostPolicy;
  estimateMaximumCost?(input: ModelCostInput): number;
  plan(input: ModelPlanInput): Promise<ModelPlan>;
  sanitizeError?(error: unknown): string;
  toJSON?(): JsonValue;
}

type DeterministicPlans = Record<string, ModelPlan | Omit<ModelPlan, 'usage'>>;

export class DeterministicModelAdapter implements ModelAdapter {
  readonly name = 'deterministic';
  readonly model = 'deterministic';
  readonly configuration: Record<string, JsonValue> = { provider: 'deterministic' };
  readonly repeatCount = 1;
  readonly costPolicy = { kind: 'zero' } as const;

  constructor(private readonly plans: DeterministicPlans) {}

  async plan(input: ModelPlanInput): Promise<ModelPlan> {
    const fixturePlan = this.plans[input.task.id];
    if (!fixturePlan) {
      throw new Error(`No deterministic plan exists for task ${JSON.stringify(input.task.id)}`);
    }
    return ModelPlanSchema.parse(fixturePlan);
  }

  toJSON(): JsonValue {
    return {
      name: this.name,
      model: this.model,
      configuration: this.configuration,
    };
  }
}

const environmentVariableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const sensitiveQueryName = /(?:key|access[-_]?token|auth|bearer|credential|pass(?:word|phrase)?|pwd|secret|token|signature|assertion|jwt|private|session|(?:^|[-_.])sig(?:$|[-_.]))/i;

const ModelBaseUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const loopback = url.hostname === 'localhost'
    || url.hostname === '127.0.0.1'
    || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    context.addIssue({
      code: 'custom',
      message: 'Model base URL requires HTTPS except for explicit loopback HTTP',
    });
  }
  if (url.username || url.password) {
    context.addIssue({ code: 'custom', message: 'Model base URL must not contain userinfo credentials' });
  }
  if ([...url.searchParams.keys()].some((name) => sensitiveQueryName.test(name))) {
    context.addIssue({ code: 'custom', message: 'Model base URL must not contain a query credential' });
  }
  if (url.hash) {
    context.addIssue({ code: 'custom', message: 'Model base URL must not contain a fragment' });
  }
});

export const OpenAICompatibleConfigSchema = z.object({
  model: z.string().min(1),
  baseUrl: ModelBaseUrlSchema,
  temperature: z.number().finite().min(0).max(2),
  maxTokens: z.number().int().positive(),
  apiKeyEnv: z.string().regex(environmentVariableName, 'apiKeyEnv must name an environment variable'),
  maxToolCalls: z.number().int().positive(),
  costCap: z.number().finite().nonnegative(),
  pricing: z.object({
    inputPerMillionTokens: z.number().finite().nonnegative(),
    outputPerMillionTokens: z.number().finite().nonnegative(),
  }).refine(
    (pricing) => pricing.inputPerMillionTokens > 0 || pricing.outputPerMillionTokens > 0,
    'Metered model pricing must include a positive token rate',
  ),
  timeout: z.number().int().positive(),
  repeatCount: z.number().int().positive(),
  maxOutputBytes: z.number().int().positive().default(1024 * 1024),
});

export type OpenAICompatibleConfig = z.input<typeof OpenAICompatibleConfigSchema>;
type ParsedOpenAICompatibleConfig = z.output<typeof OpenAICompatibleConfigSchema>;

export interface OpenAICompatibleDependencies {
  fetch?: typeof globalThis.fetch;
  env?: NodeJS.ProcessEnv;
}

interface OpenAIUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redactText(value: string, secret: string | undefined): string {
  return secret ? value.split(secret).join('[REDACTED]') : value;
}

function redactValue(value: JsonValue, secret: string): JsonValue {
  if (typeof value === 'string') {
    return redactText(value, secret);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, secret));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item, secret)]));
  }
  return value;
}

function responseEndpoint(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`;
  return url.toString();
}

async function readLimitedBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const bytes = Number(declaredLength);
    if (Number.isFinite(bytes) && bytes > maxBytes) {
      await response.body?.cancel();
      throw new Error(`Model response content-length exceeded ${maxBytes} bytes`);
    }
  }
  if (!response.body) {
    return '';
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let rejectAborted: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject;
  });
  const abortRead = () => {
    const reason = signal.reason instanceof Error ? signal.reason : new Error('Model response read aborted');
    void reader.cancel(reason);
    rejectAborted?.(reason);
  };
  if (signal.aborted) {
    abortRead();
  } else {
    signal.addEventListener('abort', abortRead, { once: true });
  }
  try {
    while (true) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Model response exceeded ${maxBytes} bytes`);
      }
      chunks.push(next.value);
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    signal.removeEventListener('abort', abortRead);
    reader.releaseLock();
  }
}

function parseToolArguments(value: unknown, tool: string): Record<string, JsonValue> {
  if (typeof value !== 'string') {
    throw new Error(`OpenAI-compatible tool arguments for ${JSON.stringify(tool)} were not a JSON string`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`OpenAI-compatible tool arguments for ${JSON.stringify(tool)} were not valid JSON`);
  }
  return JsonObjectSchema.parse(parsed);
}

export class OpenAICompatibleModelAdapter implements ModelAdapter {
  readonly name = 'openai-compatible';
  readonly model: string;
  readonly configuration: Record<string, JsonValue>;
  readonly repeatCount: number;
  readonly costPolicy: ModelCostPolicy;
  private readonly fetchImplementation: typeof globalThis.fetch;
  private readonly readApiKey: () => string | undefined;
  private readonly config: ParsedOpenAICompatibleConfig;
  private activeSecret: string | undefined;

  constructor(input: OpenAICompatibleConfig, dependencies: OpenAICompatibleDependencies = {}) {
    this.config = OpenAICompatibleConfigSchema.parse(input);
    this.model = this.config.model;
    this.repeatCount = this.config.repeatCount;
    this.costPolicy = { kind: 'metered', cap: this.config.costCap };
    this.configuration = {
      provider: this.name,
      model: this.config.model,
      baseUrl: this.config.baseUrl,
      temperature: this.config.temperature,
      maxTokens: this.config.maxTokens,
      apiKeyEnv: this.config.apiKeyEnv,
      maxToolCalls: this.config.maxToolCalls,
      costCap: this.config.costCap,
      pricing: this.config.pricing,
      timeout: this.config.timeout,
      repeatCount: this.config.repeatCount,
      maxOutputBytes: this.config.maxOutputBytes,
    };
    this.fetchImplementation = dependencies.fetch ?? globalThis.fetch;
    const environment = dependencies.env ?? process.env;
    this.readApiKey = () => environment[this.config.apiKeyEnv];
  }

  sanitizeError(error: unknown): string {
    return redactText(errorMessage(error), this.activeSecret);
  }

  toJSON(): JsonValue {
    return {
      name: this.name,
      model: this.model,
      configuration: this.configuration,
    };
  }

  private request(input: Pick<ModelPlanInput, 'task' | 'tools'>) {
    return {
      model: this.config.model,
      temperature: this.config.temperature,
      max_tokens: this.config.maxTokens,
      messages: [{ role: 'user', content: input.task.prompt }],
      tools: input.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          ...(tool.description === undefined ? {} : { description: tool.description }),
          parameters: tool.inputSchema,
        },
      })),
    };
  }

  estimateMaximumCost(input: ModelCostInput): number {
    const requestBytes = Buffer.byteLength(JSON.stringify(this.request(input)));
    return (
      requestBytes * this.config.pricing.inputPerMillionTokens
      + this.config.maxTokens * this.config.pricing.outputPerMillionTokens
    ) / 1_000_000;
  }

  async plan(input: ModelPlanInput): Promise<ModelPlan> {
    const apiKey = this.readApiKey();
    if (!apiKey) {
      throw new Error(`API key environment variable ${this.config.apiKeyEnv} is not set`);
    }
    this.activeSecret = apiKey;
    const controller = new AbortController();
    const abortFromTask = () => controller.abort(input.signal?.reason);
    if (input.signal?.aborted) {
      abortFromTask();
    } else {
      input.signal?.addEventListener('abort', abortFromTask, { once: true });
    }
    const timeout = setTimeout(() => controller.abort(new Error('Model request timed out')), this.config.timeout);
    timeout.unref();

    try {
      const request = this.request(input);
      const availableCost = Math.min(input.remainingCost ?? this.config.costCap, this.config.costCap);
      const preflightCost = this.estimateMaximumCost({
        task: input.task,
        tools: input.tools,
        remainingCost: availableCost,
      });
      if (preflightCost > availableCost) {
        throw new ModelCostError(
          'cost-cap',
          `Preflight cost cap check: estimated cost ${preflightCost} exceeds configured cap ${availableCost}`,
        );
      }
      const response = await Promise.race([
        this.fetchImplementation(responseEndpoint(this.config.baseUrl), {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(request),
          signal: controller.signal,
        }),
        new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error('Model request timed out')), { once: true });
        }),
      ]);
      const body = await readLimitedBody(response, this.config.maxOutputBytes, controller.signal);
      if (!response.ok) {
        throw new Error(`OpenAI-compatible request failed with HTTP ${response.status}: ${body}`);
      }

      const raw: unknown = JSON.parse(body);
      assertJsonSerializable(raw);
      const payload = redactValue(raw, apiKey);
      if (payload === null || Array.isArray(payload) || typeof payload !== 'object') {
        throw new Error('OpenAI-compatible response was not an object');
      }
      const choices = payload.choices;
      const first = Array.isArray(choices) ? choices[0] : undefined;
      const message = first && typeof first === 'object' && !Array.isArray(first) ? first.message : undefined;
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        throw new Error('OpenAI-compatible response did not contain a message');
      }
      const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (rawCalls.length > this.config.maxToolCalls) {
        throw new Error(`Model selected ${rawCalls.length} tools, exceeding the limit of ${this.config.maxToolCalls}`);
      }
      const toolCalls = rawCalls.map((call) => {
        if (!call || typeof call !== 'object' || Array.isArray(call)) {
          throw new Error('OpenAI-compatible response contained an invalid tool call');
        }
        const fn = call.function;
        if (!fn || typeof fn !== 'object' || Array.isArray(fn) || typeof fn.name !== 'string') {
          throw new Error('OpenAI-compatible response contained an invalid function call');
        }
        return {
          tool: fn.name,
          arguments: parseToolArguments(fn.arguments, fn.name),
        };
      });
      const usage = payload.usage && typeof payload.usage === 'object' && !Array.isArray(payload.usage)
        ? payload.usage as OpenAIUsage
        : {};
      if (
        !Number.isSafeInteger(usage.prompt_tokens)
        || (usage.prompt_tokens as number) < 0
        || !Number.isSafeInteger(usage.completion_tokens)
        || (usage.completion_tokens as number) < 0
      ) {
        throw new ModelCostError(
          'cost-unknown',
          'Metered provider response omitted valid standard token usage',
        );
      }
      const inputTokens = usage.prompt_tokens as number;
      const outputTokens = usage.completion_tokens as number;
      const estimatedCost = (
        inputTokens * this.config.pricing.inputPerMillionTokens
        + outputTokens * this.config.pricing.outputPerMillionTokens
      ) / 1_000_000;
      if (estimatedCost > availableCost) {
        throw new ModelCostError(
          'cost-cap',
          `Estimated model cost ${estimatedCost} exceeds configured cap ${availableCost}`,
        );
      }
      return ModelPlanSchema.parse({
        toolCalls,
        finalResponse: message.content ?? '',
        usage: {
          inputTokens,
          outputTokens,
          estimatedCost,
        },
      });
    } catch (error) {
      if (error instanceof ModelCostError) {
        throw new ModelCostError(error.category, this.sanitizeError(error));
      }
      throw new Error(this.sanitizeError(error));
    } finally {
      clearTimeout(timeout);
      input.signal?.removeEventListener('abort', abortFromTask);
    }
  }
}

export function createOpenAICompatibleAdapter(
  config: OpenAICompatibleConfig,
  dependencies: OpenAICompatibleDependencies = {},
): OpenAICompatibleModelAdapter {
  return new OpenAICompatibleModelAdapter(config, dependencies);
}
