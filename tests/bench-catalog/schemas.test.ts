import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  AdjudicationSchema,
  BatchBudgetSchema,
  BenchServerSchema,
  BenchTaskSchema,
  loadBenchCatalog,
  validateTaskDistribution,
} from '@acl/bench-catalog';

const verifiedServer = {
  schemaVersion: 1,
  id: 'local-contract-server',
  category: 'readonly',
  source: 'https://example.test/local-contract-server',
  revision: 'abc123',
  license: 'MIT',
  transport: 'stdio',
  safetyMode: 'mock',
  authentication: 'none',
  status: 'verified',
  reproductionCommand: 'pnpm start:mock',
  discoveredToolCount: 3,
  contractHash: 'sha256:abc123',
  evidencePath: 'artifacts/contract-bench/local-contract-server.json',
};

const task = {
  schemaVersion: 1,
  id: 'find-a-local-record',
  serverId: verifiedServer.id,
  category: 'simple',
  prompt: 'Find the record with identifier A-123.',
  assertions: [{ type: 'tool-call', tool: 'record_lookup' }],
  riskLevel: 'safe',
  safetyMode: 'mock',
};

describe('benchmark catalog schemas', () => {
  test('requires complete metadata and verification evidence for verified servers', () => {
    expect(() => BenchServerSchema.parse({ id: 'x', category: 'readonly' })).toThrow();
    expect(() => BenchServerSchema.parse({ ...verifiedServer, unexpected: true })).toThrow();
    expect(() => BenchServerSchema.parse({
      ...verifiedServer,
      reproductionCommand: undefined,
    })).toThrow();
    expect(BenchServerSchema.parse(verifiedServer)).toEqual(verifiedServer);
  });

  test('requires safe, independently prompted task metadata', () => {
    expect(() => BenchTaskSchema.parse({ ...task, assertions: [] })).toThrow();
    expect(() => BenchTaskSchema.parse({ ...task, safetyMode: 'dry-run', unexpected: true })).toThrow();
    expect(BenchTaskSchema.parse(task)).toEqual(task);
  });

  test('requires finite positive batch limits', () => {
    const budget = {
      schemaVersion: 1,
      id: 'calibration',
      maxRequests: 10,
      maxToolCalls: 20,
      maxWallClockMs: 30_000,
      maxResponseBytes: 1_000_000,
      maxCostUsd: 2.5,
    };

    expect(() => BatchBudgetSchema.parse({ ...budget, maxRequests: 0 })).toThrow();
    expect(BatchBudgetSchema.parse(budget)).toEqual(budget);
  });

  test('requires a versioned adjudication decision', () => {
    const adjudication = {
      schemaVersion: 1,
      id: 'local-contract-server-missing-description',
      serverId: verifiedServer.id,
      findingId: 'missing-description',
      decision: 'true-positive',
      rationale: 'The parameter is required but undocumented.',
    };

    expect(() => AdjudicationSchema.parse({ ...adjudication, decision: 'unknown' })).toThrow();
    expect(AdjudicationSchema.parse(adjudication)).toEqual(adjudication);
  });

  test('loads sorted JSON manifests and validates each server', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      await writeFile(join(directory, 'servers.json'), JSON.stringify([verifiedServer]), 'utf8');

      await expect(loadBenchCatalog(directory)).resolves.toEqual([verifiedServer]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('counts the required task distribution', () => {
    const tasks = [
      ...Array.from({ length: 100 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ];

    expect(validateTaskDistribution(tasks)).toEqual({
      simple: 100,
      disambiguation: 100,
      multistep: 50,
      riskError: 50,
    });
  });

  test.each([
    ['299 total tasks', [
      ...Array.from({ length: 99 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['301 total tasks', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['simple count', [
      ...Array.from({ length: 99 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 101 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['disambiguation count', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 99 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['multistep count', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 49 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['risk-error count', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 49 }, () => ({ category: 'risk-error' })),
    ]],
  ])('rejects an invalid contract-bench distribution with a clear error: %s', (_reason, tasks) => {
    expect(() => validateTaskDistribution(tasks)).toThrow('Expected exactly 300 tasks');
  });
});
