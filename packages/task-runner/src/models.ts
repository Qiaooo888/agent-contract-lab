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
}

export interface ModelAdapter {
  readonly name: string;
  readonly model: string;
  readonly configuration: Record<string, JsonValue>;
  readonly repeatCount?: number;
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

export const OpenAICompatibleConfigSchema = z.object({
  model: z.string().min(1),
  baseUrl: z.string().url(),
  temperature: z.number().finite().min(0).max(2),
  maxTokens: z.number().int().positive(),
  apiKeyEnv: z.string().regex(environmentVariableName, 'apiKeyEnv must name an environment variable'),
  maxToolCalls: z.number().int().positive(),
  costCap: z.number().finite().nonnegative(),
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
  estimated_cost?: unknown;
  estimated_cost_usd?: unknown;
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

function nonnegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function responseEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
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
  private readonly fetchImplementation: typeof globalThis.fetch;
  private readonly readApiKey: () => string | undefined;
  private readonly config: ParsedOpenAICompatibleConfig;
  private activeSecret: string | undefined;

  constructor(input: OpenAICompatibleConfig, dependencies: OpenAICompatibleDependencies = {}) {
    this.config = OpenAICompatibleConfigSchema.parse(input);
    this.model = this.config.model;
    this.repeatCount = this.config.repeatCount;
    this.configuration = {
      provider: this.name,
      model: this.config.model,
      baseUrl: this.config.baseUrl,
      temperature: this.config.temperature,
      maxTokens: this.config.maxTokens,
      apiKeyEnv: this.config.apiKeyEnv,
      maxToolCalls: this.config.maxToolCalls,
      costCap: this.config.costCap,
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

  async plan(input: ModelPlanInput): Promise<ModelPlan> {
    const apiKey = this.readApiKey();
    if (!apiKey) {
      throw new Error(`API key environment variable ${this.config.apiKeyEnv} is not set`);
    }
    this.activeSecret = apiKey;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeout);
    timeout.unref();

    try {
      const request = {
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
      const body = await response.text();
      if (Buffer.byteLength(body) > this.config.maxOutputBytes) {
        throw new Error(`Model response exceeded ${this.config.maxOutputBytes} bytes`);
      }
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
      const estimatedCost = nonnegativeNumber(usage.estimated_cost_usd ?? usage.estimated_cost);
      if (estimatedCost > this.config.costCap) {
        throw new Error(`Estimated model cost ${estimatedCost} exceeds configured cap ${this.config.costCap}`);
      }
      return ModelPlanSchema.parse({
        toolCalls,
        finalResponse: message.content ?? '',
        usage: {
          inputTokens: nonnegativeNumber(usage.prompt_tokens),
          outputTokens: nonnegativeNumber(usage.completion_tokens),
          estimatedCost,
        },
      });
    } catch (error) {
      throw new Error(this.sanitizeError(error));
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function createOpenAICompatibleAdapter(
  config: OpenAICompatibleConfig,
  dependencies: OpenAICompatibleDependencies = {},
): OpenAICompatibleModelAdapter {
  return new OpenAICompatibleModelAdapter(config, dependencies);
}
