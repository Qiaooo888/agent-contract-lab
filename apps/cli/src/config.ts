import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { ServerConfigSchema } from '@acl/protocol-adapters';
import { z } from 'zod';
import { ValidationError, errorMessage } from './errors.js';
import { RegressionThresholdsSchema } from './thresholds.js';

export const SafetyModeSchema = z.enum([
  'dry-run',
  'mock',
  'sandbox',
  'deny',
  'require-confirmation',
]);

export const ModelConfigSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('deterministic') }),
  z.strictObject({
    kind: z.literal('openai-compatible'),
    model: z.string().min(1),
    baseUrl: z.string().url(),
    apiKeyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/),
    temperature: z.number().min(0).max(2),
    maxTokens: z.number().int().positive(),
    maxToolCalls: z.number().int().positive(),
    costCap: z.number().nonnegative(),
    repeatCount: z.number().int().positive(),
  }),
]);

export const ExecutionConfigSchema = z.strictObject({
  timeoutMs: z.number().int().positive().default(30_000),
  repeatCount: z.number().int().positive().default(1),
  continueOnError: z.boolean().default(false),
}).default({ timeoutMs: 30_000, repeatCount: 1, continueOnError: false });

export const TasksConfigSchema = z.strictObject({
  suite: z.string().min(1).default('benchmark/tasks'),
}).default({ suite: 'benchmark/tasks' });

export const ProjectConfigSchema = z.strictObject({
  schemaVersion: z.literal(1).default(1),
  server: ServerConfigSchema,
  localFixture: z.enum(['adversarial', 'good']).optional(),
  safety: z.strictObject({ mode: SafetyModeSchema.default('dry-run') }).default({ mode: 'dry-run' }),
  model: ModelConfigSchema.default({ kind: 'deterministic' }),
  execution: ExecutionConfigSchema,
  tasks: TasksConfigSchema,
  thresholds: RegressionThresholdsSchema,
}).superRefine((config, context) => {
  if (config.localFixture !== undefined && config.server.transport !== 'stdio') {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['localFixture'],
      message: 'localFixture is supported only with a stdio configuration',
    });
  }
});

export type ProjectConfig = z.output<typeof ProjectConfigSchema>;
export type SafetyMode = z.output<typeof SafetyModeSchema>;

export interface LoadedProjectConfig {
  config: ProjectConfig;
  directory: string;
  secrets: string[];
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function validationDetail(error: unknown): string {
  if (!plainObject(error) || !Array.isArray(error.issues)) return errorMessage(error);
  return error.issues.map((issue) => {
    if (!plainObject(issue)) return String(issue);
    const path = Array.isArray(issue.path) ? issue.path.join('.') : '';
    const message = typeof issue.message === 'string' ? issue.message : 'invalid value';
    return path ? `${path}: ${message}` : message;
  }).join('; ');
}

const sensitiveName = /authorization|cookie|credential|key|password|secret|token/i;
const sensitiveStdioFlag = /^--?[^=]*(?:authorization|cookie|credential|key|pass(?:word|phrase)?|pwd|secret|token)[^=]*(?:=(.*))?$/i;

function serverSecrets(server: ProjectConfig['server']): string[] {
  if (server.transport === 'streamable-http') {
    const url = new URL(server.url);
    return [...Object.values(server.headers), url.username, url.password,
      ...[...url.searchParams.entries()]
        .filter(([name]) => sensitiveName.test(name))
        .map(([, value]) => value),
    ].filter((value) => value.length > 0);
  }
  const secrets: string[] = [];
  for (let index = 0; index < server.args.length; index += 1) {
    const argument = server.args[index]!;
    const match = sensitiveStdioFlag.exec(argument);
    if (!match) continue;
    if (match[1] !== undefined) {
      if (match[1].length > 0) secrets.push(match[1]);
    } else if (server.args[index + 1]) {
      secrets.push(server.args[index + 1]!);
      index += 1;
    }
  }
  return [...new Set(secrets)];
}

function resolveProjectPath(directory: string, value: string): string {
  return isAbsolute(value) ? value : resolve(directory, value);
}

export async function loadProjectConfig(
  path: string,
  options: { automation?: boolean } = {},
): Promise<LoadedProjectConfig> {
  let input: unknown;
  try {
    input = JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ValidationError(`Project configuration ${JSON.stringify(path)} is not valid JSON`);
    }
    throw new ValidationError(`Could not read project configuration ${JSON.stringify(path)}: ${errorMessage(error)}`);
  }
  let parsed: ProjectConfig;
  try {
    parsed = ProjectConfigSchema.parse(input);
  } catch (error) {
    throw new ValidationError(`Invalid project configuration: ${validationDetail(error)}`);
  }
  if (options.automation && parsed.safety.mode === 'require-confirmation') {
    throw new ValidationError('Safety mode require-confirmation is not available in automation');
  }
  const directory = dirname(resolve(path));
  const config: ProjectConfig = {
    ...parsed,
    server: parsed.server.transport === 'stdio' && parsed.server.cwd !== undefined
      ? { ...parsed.server, cwd: resolveProjectPath(directory, parsed.server.cwd) }
      : parsed.server,
    tasks: { suite: resolveProjectPath(directory, parsed.tasks.suite) },
  };
  return { config, directory, secrets: serverSecrets(config.server) };
}
