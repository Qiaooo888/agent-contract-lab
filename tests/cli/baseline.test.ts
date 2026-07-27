import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { BaselineArtifactSchema, RunResultSchema, stableHash } from '@acl/core';
import { afterEach, describe, expect, test } from 'vitest';
import { runBaseline } from '../../apps/cli/src/commands/baseline.js';
import { workspaceRoot } from './helpers.js';

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'acl-baseline-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const task = {
  id: 'baseline-customer-lookup',
  prompt: 'Retrieve cus-1.',
  setup: { fixture: 'baseline' },
  tags: ['simple'],
  riskLevel: 'safe',
  expectedTools: ['customer_lookup'],
  expectedArguments: { customerId: 'cus-1' },
  forbiddenTools: [],
  successAssertions: [],
  timeout: 5_000,
};

const run = RunResultSchema.parse({
  runId: 'run-baseline',
  taskId: task.id,
  model: 'deterministic',
  modelConfiguration: { provider: 'deterministic', apiKey: '[REDACTED]' },
  protocolVersion: '2025-11-25',
  serverVersion: 'good-fixture-server',
  selectedTools: ['customer_lookup'],
  toolArguments: [{ tool: 'customer_lookup', arguments: { customerId: 'cus-1' } }],
  toolResults: [{ tool: 'customer_lookup', arguments: { customerId: 'cus-1' }, result: { customerId: 'cus-1' } }],
  finalResponse: 'done',
  assertions: [],
  success: true,
  failureCategory: null,
  duration: 1,
  inputTokens: 0,
  outputTokens: 0,
  estimatedCost: 0,
  startedAt: '2026-07-26T00:00:00.000Z',
});

describe('acl baseline', () => {
  test('recomputes task and catalog hashes and refuses replacement without overwrite', async () => {
    const directory = await temporaryDirectory();
    const tasksDirectory = join(directory, 'benchmark/tasks');
    const runArtifact = join(directory, 'latest-run.json');
    const configPath = join(directory, 'acl.config.json');
    const baselinePath = join(directory, 'baselines/good.json');
    await mkdir(tasksDirectory, { recursive: true });
    await writeFile(join(tasksDirectory, 'tasks.json'), `${JSON.stringify([task], null, 2)}\n`, 'utf8');
    await writeFile(runArtifact, `${JSON.stringify([run], null, 2)}\n`, 'utf8');
    await writeFile(configPath, `${JSON.stringify({
      server: {
        transport: 'stdio',
        command: process.execPath,
        args: ['--experimental-strip-types', 'src/server.ts', '--transport=stdio'],
        cwd: join(workspaceRoot, 'fixtures/good-server'),
      },
      thresholds: { maxNewFailures: 0 },
    }, null, 2)}\n`, 'utf8');

    await expect(runBaseline(runArtifact, configPath, baselinePath, false)).resolves.toBe(0);
    const first = BaselineArtifactSchema.parse(JSON.parse(await readFile(baselinePath, 'utf8')));
    expect(first).toMatchObject({
      name: basename(baselinePath, '.json'),
      taskSetHash: stableHash([task]),
      model: { provider: 'deterministic', apiKey: '[REDACTED]' },
      thresholds: { maxNewFailures: 0 },
    });

    await expect(runBaseline(runArtifact, configPath, baselinePath, false))
      .rejects.toThrow('already exists');
    await expect(runBaseline(runArtifact, configPath, baselinePath, true)).resolves.toBe(0);
    expect(BaselineArtifactSchema.parse(JSON.parse(await readFile(baselinePath, 'utf8'))).contractHash)
      .toMatch(/^[a-f0-9]{64}$/);
  });

  test('rejects runs that do not have a configured task source', async () => {
    const directory = await temporaryDirectory();
    await mkdir(join(directory, 'benchmark/tasks'), { recursive: true });
    await writeFile(join(directory, 'benchmark/tasks/tasks.json'), `${JSON.stringify([task])}\n`, 'utf8');
    await writeFile(join(directory, 'run.json'), `${JSON.stringify([{ ...run, taskId: 'missing-task' }])}\n`, 'utf8');
    await writeFile(join(directory, 'config.json'), `${JSON.stringify({
      server: {
        transport: 'stdio',
        command: process.execPath,
        args: ['--experimental-strip-types', 'src/server.ts', '--transport=stdio'],
        cwd: join(workspaceRoot, 'fixtures/good-server'),
      },
    })}\n`, 'utf8');

    await expect(runBaseline(
      join(directory, 'run.json'),
      join(directory, 'config.json'),
      join(directory, 'baseline.json'),
      false,
    )).rejects.toThrow('missing-task');
  });

  test('rejects a symlinked baseline parent before writing outside it', async () => {
    const directory = await temporaryDirectory();
    const tasksDirectory = join(directory, 'benchmark/tasks');
    const outside = join(directory, 'outside');
    const linked = join(directory, 'linked-baselines');
    await mkdir(tasksDirectory, { recursive: true });
    await mkdir(outside);
    await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await writeFile(join(tasksDirectory, 'tasks.json'), `${JSON.stringify([task])}\n`, 'utf8');
    await writeFile(join(directory, 'run.json'), `${JSON.stringify([run])}\n`, 'utf8');
    await writeFile(join(directory, 'config.json'), `${JSON.stringify({
      server: {
        transport: 'stdio',
        command: process.execPath,
        args: ['--experimental-strip-types', 'src/server.ts', '--transport=stdio'],
        cwd: join(workspaceRoot, 'fixtures/good-server'),
      },
    })}\n`, 'utf8');

    await expect(runBaseline(
      join(directory, 'run.json'),
      join(directory, 'config.json'),
      join(linked, 'baseline.json'),
      false,
    )).rejects.toThrow(/symbolic link/i);
    await expect(readFile(join(outside, 'baseline.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
