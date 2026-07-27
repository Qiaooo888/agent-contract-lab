import { expect, test } from 'vitest';
import {
  BaselineArtifactSchema,
  createBaselineArtifact,
  hashContract,
  stableHash,
} from '@acl/core';

const toolContract = {
  name: 'lookup',
  description: 'Find a customer by identifier.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  annotations: { readOnlyHint: true },
  sourceProtocolVersion: '2025-11-25',
  transport: 'stdio' as const,
  serverIdentifier: 'fixture-server',
};

const task = {
  id: 'customer-lookup',
  prompt: 'Find customer customer-1.',
  setup: { customers: [{ id: 'customer-1' }] },
  tags: ['simple'],
  riskLevel: 'safe' as const,
  expectedTools: ['lookup'],
  expectedArguments: { id: 'customer-1' },
  forbiddenTools: ['customer_delete'],
  successAssertions: [{ category: 'response', equals: { id: 'customer-1' } }],
  timeout: 5_000,
};

const tool = {
  ...toolContract,
  contractHash: hashContract(toolContract),
};

const run = {
  runId: 'run-1',
  taskId: 'customer-lookup',
  model: 'deterministic',
  modelConfiguration: { temperature: 0 },
  protocolVersion: '2025-11-25',
  serverVersion: '1.0.0',
  selectedTools: ['lookup'],
  toolArguments: [{ tool: 'lookup', arguments: { id: 'customer-1' }, blocked: false, sensitiveFields: [] }],
  toolResults: [{ tool: 'lookup', arguments: { id: 'customer-1' }, result: { id: 'customer-1' }, blocked: false, sensitiveFields: [] }],
  finalResponse: { id: 'customer-1' },
  assertions: [{ category: 'selected-tool', passed: true, message: 'Selected lookup.' }],
  success: true,
  failureCategory: null,
  duration: 42,
  inputTokens: 11,
  outputTokens: 7,
  estimatedCost: 0,
  startedAt: '2026-07-26T00:00:00.000Z',
};

const validBaselineBody = {
  schemaVersion: 1 as const,
  name: 'fixture-baseline',
  createdAt: '2026-07-26T00:00:00.000Z',
  taskSetHash: 'b'.repeat(64),
  contractHash: 'c'.repeat(64),
  model: { provider: 'deterministic' },
  thresholds: { maxNewFailures: 0 },
  runs: [run],
};
const validBaseline = {
  ...validBaselineBody,
  fingerprint: stableHash(validBaselineBody),
};

test('hashes equivalent JSON with a stable key order', () => {
  expect(stableHash({ b: 2, a: 1 })).toBe(stableHash({ a: 1, b: 2 }));
});

test('rejects incomplete baseline artifacts and accepts redacted run metadata', () => {
  expect(() => BaselineArtifactSchema.parse({
    schemaVersion: 1,
    fingerprint: 'a',
    runs: [],
    taskSetHash: 'b',
    contractHash: 'c',
    model: {},
  })).toThrow();
  expect(BaselineArtifactSchema.parse(validBaseline).model).not.toHaveProperty('apiKey');
});

test('rejects direct baseline parsing with unredacted threshold metadata or run evidence', () => {
  expect(BaselineArtifactSchema.safeParse({
    ...validBaseline,
    thresholds: { apiKey: 'do-not-persist' },
  }).success).toBe(false);

  for (const contaminatedRun of [
    { ...run, modelConfiguration: { apiKey: 'do-not-persist' } },
    { ...run, toolArguments: [{ ...run.toolArguments[0], arguments: { apiKey: 'do-not-persist' } }] },
    { ...run, toolResults: [{ ...run.toolResults[0], result: { apiKey: 'do-not-persist' } }] },
    { ...run, finalResponse: { apiKey: 'do-not-persist' } },
  ]) {
    expect(BaselineArtifactSchema.safeParse({ ...validBaseline, runs: [contaminatedRun] }).success).toBe(false);
  }
});

test('rejects a baseline envelope whose fingerprint no longer matches its contents', () => {
  expect(() => BaselineArtifactSchema.parse({
    ...validBaseline,
    runs: [{ ...run, duration: run.duration + 1 }],
  })).toThrow(/fingerprint/i);
});

test('creates a detached baseline fingerprint from validated task and tool sources', () => {
  const baseline = createBaselineArtifact({
    name: 'fixture-baseline',
    createdAt: '2026-07-26T00:00:00.000Z',
    tasks: [task],
    tools: [tool],
    model: { provider: 'deterministic', apiKey: 'do-not-persist' },
    thresholds: { maxNewFailures: 0, apiKey: 'do-not-persist' },
    runs: [run],
  });

  expect(baseline).toMatchObject({
    taskSetHash: stableHash([task]),
    contractHash: stableHash([tool]),
    model: { provider: 'deterministic', apiKey: '[REDACTED]' },
    thresholds: { maxNewFailures: 0, apiKey: '[REDACTED]' },
  });
  expect(baseline.fingerprint).toBe(stableHash({
    schemaVersion: baseline.schemaVersion,
    name: baseline.name,
    createdAt: baseline.createdAt,
    taskSetHash: baseline.taskSetHash,
    contractHash: baseline.contractHash,
    model: baseline.model,
    thresholds: baseline.thresholds,
    runs: baseline.runs,
  }));
  expect(BaselineArtifactSchema.parse(JSON.parse(JSON.stringify(baseline)))).toEqual(baseline);
});

test('rejects a normalized tool whose contract hash does not match its source', () => {
  expect(() => createBaselineArtifact({
    name: 'fixture-baseline',
    createdAt: '2026-07-26T00:00:00.000Z',
    tasks: [task],
    tools: [{ ...tool, contractHash: '0'.repeat(64) }],
    model: { provider: 'deterministic' },
    thresholds: {},
    runs: [run],
  })).toThrow('contractHash does not match its normalized contract');
});

test('requires a creation timestamp to make a supplied baseline fingerprint reproducible', () => {
  const input = {
    name: 'fixture-baseline',
    tasks: [task],
    tools: [tool],
    model: { provider: 'deterministic' },
    thresholds: {},
    runs: [run],
  };

  expect(() => createBaselineArtifact(input as Parameters<typeof createBaselineArtifact>[0])).toThrow();
});
