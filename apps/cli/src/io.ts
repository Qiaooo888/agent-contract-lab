import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  BaselineArtifactSchema,
  RunResultSchema,
  assertJsonSerializable,
  type JsonValue,
  type RunResult,
} from '@acl/core';
import {
  ServerConfigSchema,
  type ServerConfig,
} from '@acl/protocol-adapters';
import type { RegressionThresholds } from '@acl/regression';
import { ValidationError, errorMessage } from './errors.js';
import { parseRegressionThresholds } from './thresholds.js';

export interface LoadedServerConfig {
  config: ServerConfig;
  fixtureStyle?: 'adversarial' | 'good';
  secrets: string[];
}

export interface LoadedRuns {
  runs: RunResult[];
  thresholds: RegressionThresholds;
}

async function readJson(path: string, label: string): Promise<unknown> {
  let source: string;
  try {
    source = await readFile(path, 'utf8');
  } catch (error) {
    throw new ValidationError(`Could not read ${label} ${JSON.stringify(path)}: ${errorMessage(error)}`);
  }
  try {
    return JSON.parse(source);
  } catch {
    throw new ValidationError(`${label} ${JSON.stringify(path)} is not valid JSON`);
  }
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

export function parseJsonObjectInput(source: string, label: string): Record<string, JsonValue> {
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch {
    throw new ValidationError(`${label} must be valid JSON`);
  }
  try {
    assertJsonSerializable(value);
  } catch {
    throw new ValidationError(`${label} must contain only JSON-safe values`);
  }
  if (!plainObject(value)) {
    throw new ValidationError(`${label} must be a JSON object`);
  }
  return value as Record<string, JsonValue>;
}

const sensitiveName = /authorization|cookie|credential|key|password|secret|token/i;
const sensitiveStdioFlag = /^--?[^=]*(?:authorization|cookie|credential|key|pass(?:word|phrase)?|pwd|secret|token)[^=]*(?:=(.*))?$/i;

function collectSecrets(value: unknown, key = '', allStringsSensitive = false): string[] {
  if (typeof value === 'string') {
    const direct = allStringsSensitive || sensitiveName.test(key)
      ? [value, value.replace(/^Bearer\s+/i, '')]
      : [];
    if (key !== 'url') return direct;
    try {
      const url = new URL(value);
      return [
        ...direct,
        url.username,
        url.password,
        ...[...url.searchParams.entries()]
          .filter(([name]) => sensitiveName.test(name))
          .map(([, secret]) => secret),
      ].filter((secret) => secret.length > 0);
    } catch {
      return direct;
    }
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectSecrets(item, key, allStringsSensitive));
  }
  if (!plainObject(value)) return [];
  return Object.entries(value).flatMap(([nestedKey, nested]) => collectSecrets(
    nested,
    nestedKey,
    allStringsSensitive || nestedKey === 'headers',
  ));
}

function collectStdioArgumentSecrets(input: Record<string, unknown>): string[] {
  if (input.transport !== 'stdio' || !Array.isArray(input.args)) return [];
  const secrets: string[] = [];
  for (let index = 0; index < input.args.length; index += 1) {
    const argument = input.args[index];
    if (typeof argument !== 'string') continue;
    const match = sensitiveStdioFlag.exec(argument);
    if (!match) continue;
    const equalsValue = match[1];
    if (equalsValue !== undefined) {
      if (equalsValue.length > 0) secrets.push(equalsValue);
      continue;
    }
    const next = input.args[index + 1];
    if (typeof next === 'string' && next.length > 0) {
      secrets.push(next);
      index += 1;
    }
  }
  return secrets;
}

function validationDetail(error: unknown): string {
  if (!plainObject(error) || !Array.isArray(error.issues)) return errorMessage(error);
  return error.issues
    .map((issue) => {
      if (!plainObject(issue)) return String(issue);
      const path = Array.isArray(issue.path) ? issue.path.join('.') : '';
      const message = typeof issue.message === 'string' ? issue.message : 'invalid value';
      return path ? `${path}: ${message}` : message;
    })
    .join('; ');
}

export async function loadServerConfig(path: string): Promise<LoadedServerConfig> {
  const input = await readJson(path, 'server configuration');
  if (!plainObject(input)) {
    throw new ValidationError('Server configuration must be a JSON object');
  }
  const { localFixture: fixtureStyle, ...serverInput } = input;
  let config: ServerConfig;
  try {
    config = ServerConfigSchema.parse(serverInput);
  } catch (error) {
    throw new ValidationError(`Invalid server configuration: ${validationDetail(error)}`);
  }
  if (
    fixtureStyle !== undefined
    && fixtureStyle !== 'adversarial'
    && fixtureStyle !== 'good'
  ) {
    throw new ValidationError('localFixture must be "adversarial" or "good"');
  }
  if (fixtureStyle !== undefined && config.transport !== 'stdio') {
    throw new ValidationError('localFixture is supported only with a stdio configuration');
  }
  if (config.transport === 'stdio' && config.cwd !== undefined) {
    config = {
      ...config,
      cwd: resolve(dirname(resolve(path)), config.cwd),
    };
  }
  return {
    config,
    ...(fixtureStyle === undefined ? {} : { fixtureStyle }),
    secrets: [...new Set([
      ...collectSecrets(input),
      ...collectStdioArgumentSecrets(input),
    ])],
  };
}

function parseRun(value: unknown, label: string): RunResult {
  const parsed = RunResultSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(`${label} is not a valid run result: ${validationDetail(parsed.error)}`);
  }
  return parsed.data;
}

function parseThresholds(value: unknown): RegressionThresholds {
  try {
    return parseRegressionThresholds(value);
  } catch (error) {
    throw new ValidationError(`Invalid regression thresholds: ${validationDetail(error)}`);
  }
}

function looksLikeBaselineArtifact(value: unknown): value is Record<string, unknown> {
  if (!plainObject(value) || !('runs' in value)) return false;
  return [
    'schemaVersion',
    'name',
    'createdAt',
    'fingerprint',
    'taskSetHash',
    'contractHash',
    'model',
  ].some((field) => field in value);
}

export async function loadRuns(path: string): Promise<LoadedRuns> {
  const input = await readJson(path, 'run artifact');
  let rawRuns: unknown;
  let rawThresholds: unknown;
  if (Array.isArray(input)) {
    rawRuns = input;
  } else if (looksLikeBaselineArtifact(input)) {
    const parsed = BaselineArtifactSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError(`Invalid baseline artifact: ${validationDetail(parsed.error)}`);
    }
    rawRuns = parsed.data.runs;
    rawThresholds = parsed.data.thresholds;
  } else if (plainObject(input) && Array.isArray(input.runs)) {
    rawRuns = input.runs;
    rawThresholds = input.thresholds;
  } else {
    rawRuns = [input];
  }
  const runs = (rawRuns as unknown[]).map((value, index) => parseRun(
    value,
    `Run artifact entry ${index}`,
  ));
  return { runs, thresholds: parseThresholds(rawThresholds) };
}

export async function loadReportInput(path: string): Promise<RunResult | RunResult[]> {
  const input = await readJson(path, 'run result');
  if (Array.isArray(input)) {
    return input.map((value, index) => parseRun(value, `Run result entry ${index}`));
  }
  return parseRun(input, 'Run result');
}
