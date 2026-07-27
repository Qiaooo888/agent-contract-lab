import { z } from 'zod';
import { stableHash } from './hash.js';
import {
  JsonValueSchema,
  NormalizedToolSchema,
  RunResultSchema,
  TestTaskSchema,
  type JsonValue,
  type NormalizedTool,
  type RunResult,
  type TestTask,
} from './models.js';
import { redactRunResult, redactSensitiveData } from './redaction.js';

type JsonObject = Record<string, JsonValue>;

const redacted = '[REDACTED]';
const sensitiveFields = [
  'apiKey', 'api_key', 'accessToken', 'access_token', 'authorization', 'cookie',
  'password', 'secret', 'token', 'credential', 'credentials', 'key',
];

const JsonObjectSchema = JsonValueSchema.refine(
  (value): value is JsonObject => value !== null && !Array.isArray(value) && typeof value === 'object',
  'Expected a JSON object',
);

const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);

function containsUnredactedSensitiveData(value: JsonValue): boolean {
  if (Array.isArray(value)) return value.some(containsUnredactedSensitiveData);
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) => (
    sensitiveFields.includes(key) ? item !== redacted : containsUnredactedSensitiveData(item)
  ));
}

/**
 * A versioned, JSON-only envelope for persisted baseline evidence.
 * Fingerprints are created from source data by createBaselineArtifact.
 */
export const BaselineArtifactSchema = z.strictObject({
  schemaVersion: z.literal(1),
  name: z.string().min(1),
  createdAt: z.string().datetime(),
  fingerprint: HashSchema,
  taskSetHash: HashSchema,
  contractHash: HashSchema,
  model: JsonObjectSchema,
  thresholds: JsonObjectSchema,
  runs: z.array(RunResultSchema).min(1),
}).superRefine((artifact, context) => {
  const requireRedaction = (value: JsonValue, path: PropertyKey[]) => {
    if (!containsUnredactedSensitiveData(value)) return;
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message: 'Persisted baseline evidence must redact sensitive fields',
    });
  };
  requireRedaction(artifact.model, ['model']);
  requireRedaction(artifact.thresholds, ['thresholds']);
  artifact.runs.forEach((run, index) => requireRedaction(run, ['runs', index]));
  const { fingerprint, ...fingerprintSource } = artifact;
  if (fingerprint !== stableHash(fingerprintSource)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['fingerprint'],
      message: 'Baseline fingerprint does not match the persisted envelope',
    });
  }
});

export type BaselineArtifact = z.infer<typeof BaselineArtifactSchema>;

export interface CreateBaselineArtifactInput {
  readonly name: string;
  /** Explicit timestamps keep a fully specified baseline fingerprint reproducible. */
  readonly createdAt: string;
  readonly tasks: readonly TestTask[];
  readonly tools: readonly NormalizedTool[];
  readonly model: JsonObject;
  readonly thresholds: JsonObject;
  readonly runs: readonly RunResult[];
}

function validatedTools(tools: readonly NormalizedTool[]): NormalizedTool[] {
  const parsed = NormalizedToolSchema.array().parse(tools);
  for (const tool of parsed) {
    const { contractHash, ...contract } = tool;
    if (contractHash !== stableHash(contract)) {
      throw new TypeError(`Tool ${tool.name} contractHash does not match its normalized contract`);
    }
  }
  return parsed;
}

function redactModelSummary(model: JsonObject): JsonObject {
  return redactSensitiveData(model, { sensitiveFields });
}

function redactMetadata(metadata: JsonObject): JsonObject {
  return redactSensitiveData(metadata, { sensitiveFields });
}

/**
 * Builds a redacted, validated baseline envelope and computes every persisted hash
 * from its task and normalized-tool source data.
 */
export function createBaselineArtifact(input: CreateBaselineArtifactInput): BaselineArtifact {
  const tasks = TestTaskSchema.array().min(1).parse(input.tasks);
  const tools = validatedTools(input.tools);
  const model = redactModelSummary(JsonObjectSchema.parse(input.model));
  const thresholds = redactMetadata(JsonObjectSchema.parse(input.thresholds));
  const runs = input.runs.map((run) => {
    const parsed = RunResultSchema.parse(run);
    return redactRunResult(RunResultSchema.parse(redactSensitiveData(parsed, { sensitiveFields })));
  });
  const artifactWithoutFingerprint = {
    schemaVersion: 1 as const,
    name: z.string().min(1).parse(input.name),
    createdAt: z.string().datetime().parse(input.createdAt),
    taskSetHash: stableHash(tasks),
    contractHash: stableHash(tools),
    model,
    thresholds,
    runs,
  };
  return BaselineArtifactSchema.parse({
    ...artifactWithoutFingerprint,
    fingerprint: stableHash(artifactWithoutFingerprint),
  });
}
