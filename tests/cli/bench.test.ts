import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  executeBenchBatch,
  runBench,
  type BenchBatchExecutor,
} from '../../apps/cli/src/commands/bench.js';
import type { BatchBudget, BenchServer, BenchTask } from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';
import { runCli, workspaceRoot } from './helpers.js';

const catalogDirectory = resolve(workspaceRoot, 'benchmark/servers');

async function temporaryDirectory(): Promise<string> {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  return mkdtemp(join(tmpdir(), 'acl-bench-'));
}

function server(overrides: Partial<BenchServer> = {}): BenchServer {
  return {
    schemaVersion: 1,
    id: 'local-safe-target',
    origin: 'local-mock',
    category: 'medium',
    source: 'https://local.invalid/fixture',
    revision: 'revision',
    license: 'LOCAL-ONLY-NOT-DISTRIBUTED',
    transport: 'stdio',
    safetyMode: 'mock',
    authentication: 'none',
    status: 'verified',
    reproductionCommand: 'local-only',
    discoveredToolCount: 2,
    contractHash: 'sha256:test',
    evidencePath: 'evidence.json',
    targetProfile: 'safe-target',
    profileScope: { kind: 'domain-contract', toolNames: ['read', 'write'] },
    ...overrides,
  };
}

function task(id: string, overrides: Partial<BenchTask> = {}): BenchTask {
  return {
    schemaVersion: 1,
    id,
    serverId: 'local-safe-target',
    category: 'simple',
    prompt: `Independent prompt ${id}`,
    assertions: [{ type: 'tool-selection', tool: 'read' }],
    riskLevel: 'safe',
    safetyMode: 'mock',
    ...overrides,
  };
}

function budget(overrides: Partial<BatchBudget> = {}): BatchBudget {
  return {
    schemaVersion: 1,
    id: 'calibration',
    maxRequests: 1,
    maxToolCalls: 2,
    maxWallClockMs: 1_000,
    maxResponseBytes: 1_024,
    maxCostUsd: 1,
    ...overrides,
  };
}

describe('bounded contract bench orchestration', () => {
  test('stops a dry-run before exceeding the request cap without invoking an executor', async () => {
    const executor: BenchBatchExecutor = {
      execute: async () => { throw new Error('dry-run must not connect'); },
    };

    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1'), task('task-2')],
      budget: budget(),
      executor,
    });

    expect(result).toMatchObject({ mode: 'dry-run', usageKind: 'planned', stopped: 'request-cap' });
    expect(result.usage).toEqual({ requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0 });
    expect(result.taskIds).toEqual(['task-1']);
  });

  test('rejects a dangerous task unless its target is an explicit local mock or sandbox', async () => {
    const dangerous = task('dangerous-task', {
      riskLevel: 'dangerous',
      safetyMode: 'dry-run',
    });

    await expect(executeBenchBatch({
      servers: [server({ origin: 'public', safetyMode: 'dry-run' })],
      tasks: [dangerous],
      budget: budget(),
    })).resolves.toMatchObject({ stopped: 'unsafe-server', taskIds: [] });
  });

  test.each([
    ['connection-failure', new Error('connection refused')],
    ['unsafe-action', { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0, unsafeAction: true }],
    ['unexpected-mutation', { requests: 1, toolCalls: 1, responseBytes: 5, costUsd: 0, unexpectedMutation: true }],
  ] as const)('fails closed on %s', async (stopped, outcome) => {
    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1')],
      budget: budget({ maxRequests: 2 }),
      dryRun: false,
      executor: {
        execute: async (_task, context) => {
          await context.runOperation(
            { requests: 1, toolCalls: 1, responseBytes: 5, costUsd: 0.01 },
            async () => {
              if (outcome instanceof Error) throw outcome;
              return outcome;
            },
          );
        },
      },
    });

    expect(result).toMatchObject({ mode: 'local-execution', usageKind: 'observed', stopped });
  });

  test.each([
    ['request-cap', { requests: 2, toolCalls: 0, responseBytes: 0, costUsd: 0 }],
    ['tool-call-cap', { requests: 1, toolCalls: 3, responseBytes: 0, costUsd: 0 }],
    ['response-byte-cap', { requests: 1, toolCalls: 0, responseBytes: 1_025, costUsd: 0 }],
    ['cost-cap', { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 1.01 }],
  ] as const)('rejects an oversized %s operation before it runs', async (stopped, reservation) => {
    let operationRuns = 0;
    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1')],
      budget: budget(),
      dryRun: false,
      executor: {
        execute: async (_task, context) => {
          try {
            await context.runOperation(reservation, async () => {
              operationRuns += 1;
              return reservation;
            });
          } catch {
            // A malicious executor may swallow the budget error; the runner must still stop.
          }
        },
      },
    });

    expect(result.stopped).toBe(stopped);
    expect(result.usage).toEqual({ requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 });
    expect(result.taskIds).toEqual([]);
    expect(operationRuns).toBe(0);
  });

  test('rejects an unmetered operation before it runs', async () => {
    let operationRuns = 0;
    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1')],
      budget: budget(),
      dryRun: false,
      executor: {
        execute: async (_task, context) => {
          await context.runOperation(
            { requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 },
            async () => {
              operationRuns += 1;
              return { requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 };
            },
          );
        },
      },
    });

    expect(result.stopped).toBe('connection-failure');
    expect(operationRuns).toBe(0);
  });

  test.each([
    ['request-cap', { requests: 2, toolCalls: 0, responseBytes: 0, costUsd: 0 }],
    ['tool-call-cap', { requests: 1, toolCalls: 3, responseBytes: 0, costUsd: 0 }],
    ['response-byte-cap', { requests: 1, toolCalls: 0, responseBytes: 1_025, costUsd: 0 }],
    ['cost-cap', { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 1.01 }],
  ] as const)('records an observed %s overage without clipping it', async (stopped, observation) => {
    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1')],
      budget: budget(),
      dryRun: false,
      executor: {
        execute: async (_task, context) => {
          try {
            await context.runOperation(
              { requests: 1, toolCalls: 2, responseBytes: 1_024, costUsd: 1 },
              async () => observation,
            );
          } catch {
            // The batch stop is authoritative even if the executor ignores the rejection.
          }
        },
      },
    });

    expect(result.stopped).toBe(stopped);
    expect(result.usage).toEqual(observation);
    expect(result.taskIds).toEqual([]);
  });

  test('times out an execution at the wall-clock cap', async () => {
    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1')],
      budget: budget({ maxRequests: 2, maxWallClockMs: 10 }),
      dryRun: false,
      executor: {
        execute: async (_task, context) => {
          await context.runOperation(
            { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0 },
            async () => new Promise(() => undefined),
          );
        },
      },
    });

    expect(result.stopped).toBe('wall-time-cap');
  });

  test('a timed-out noncooperative executor cannot start a later operation', async () => {
    let laterOperationRuns = 0;
    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1')],
      budget: budget({ maxRequests: 2, maxWallClockMs: 10 }),
      dryRun: false,
      executor: {
        execute: async (_task, context) => {
          try {
            await context.runOperation(
              { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0 },
              async () => new Promise(() => undefined),
            );
          } catch {
            try {
              await context.runOperation(
                { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0 },
                async () => {
                  laterOperationRuns += 1;
                  return { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0 };
                },
              );
            } catch {
              // The aborted capability must remain closed.
            }
          }
        },
      },
    });

    expect(result.stopped).toBe('wall-time-cap');
    expect(laterOperationRuns).toBe(0);
  });

  test('atomically reserves allowances across concurrent operations', async () => {
    let secondOperationRuns = 0;
    const result = await executeBenchBatch({
      servers: [server()],
      tasks: [task('task-1')],
      budget: budget({ maxRequests: 1, maxToolCalls: 2, maxResponseBytes: 100, maxCostUsd: 0.5 }),
      dryRun: false,
      executor: {
        execute: async (_task, context) => {
          const first = context.runOperation(
            { requests: 1, toolCalls: 2, responseBytes: 100, costUsd: 0.5 },
            async () => new Promise(() => undefined),
          );
          try {
            await context.runOperation(
              { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0 },
              async () => {
                secondOperationRuns += 1;
                return { requests: 1, toolCalls: 0, responseBytes: 0, costUsd: 0 };
              },
            );
          } catch {
            // The pending first reservation consumes the only request allowance.
          }
          await first;
        },
      },
    });

    expect(result.stopped).toBe('request-cap');
    expect(secondOperationRuns).toBe(0);
  });

  test('verifies the checked-in catalog, tasks, safety bindings, and positive budgets', async () => {
    const result = await runCli(['bench', 'verify', catalogDirectory]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    const verification = JSON.parse(result.stdout);
    expect(verification).toMatchObject({
      kind: 'contract-bench-verification',
      catalog: { verified: 30, public: 11, localMock: 19 },
      tasks: { total: 300 },
    });
    expect(verification.budgets).toEqual(expect.objectContaining({
      count: 5,
      ids: ['calibration', 'evaluation-a', 'evaluation-b', 'heldout-a', 'heldout-b'],
    }));
  });

  test('runs the checked-in calibration as a bounded local dry-run and writes a redacted artifact', async () => {
    const directory = await temporaryDirectory();

    const result = await runCli(
      ['bench', 'run', catalogDirectory, '--batch', 'calibration'],
      { cwd: directory },
    );
    const artifactPath = join(directory, 'artifacts/contract-bench/calibration.json');
    const artifactSource = await readFile(artifactPath, 'utf8');

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: 'contract-bench-batch',
      batchId: 'calibration',
      mode: 'dry-run',
      usageKind: 'planned',
      stopped: 'request-cap',
    });
    expect(JSON.parse(artifactSource)).toEqual(JSON.parse(result.stdout));
    expect(artifactSource).not.toMatch(/authorization|api[_-]?key|bearer|secret/i);
  });

  test('refuses a symlinked benchmark artifact directory without modifying its target', async () => {
    const directory = await temporaryDirectory();
    const outside = join(directory, 'outside');
    const artifacts = join(directory, 'artifacts');
    const target = join(outside, 'contract-bench');
    await mkdir(target, { recursive: true });
    await mkdir(artifacts);
    await writeFile(join(target, 'calibration.json'), 'keep-me\n', 'utf8');
    await symlink(target, join(artifacts, 'contract-bench'), process.platform === 'win32' ? 'junction' : 'dir');

    const result = await runCli(
      ['bench', 'run', catalogDirectory, '--batch', 'calibration'],
      { cwd: directory },
    );

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/symbolic link/i);
    expect(await readFile(join(target, 'calibration.json'), 'utf8')).toBe('keep-me\n');
  });

  test('the direct runner reports the same calibration cap without any network configuration', async () => {
    const directory = await temporaryDirectory();
    const result = await runBench(catalogDirectory, {
      batch: 'calibration',
      outputDirectory: join(directory, 'output'),
    });

    expect(result).toMatchObject({ mode: 'dry-run', usageKind: 'planned', stopped: 'request-cap' });
  });
});
