import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BenchTaskSchema, type BenchTask } from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';
import { expectedStructuredAnswer } from '../../apps/cli/src/commands/bench.js';
import { loadHeldoutSelection } from '../../apps/cli/src/commands/bench-heldout.js';
import { runBenchReport } from '../../apps/cli/src/commands/bench-report.js';
import { workspaceRoot } from './helpers.js';

const catalogDirectory = resolve(workspaceRoot, 'benchmark/servers');
const taskDirectory = resolve(workspaceRoot, 'benchmark/contract-bench/tasks');
const checkedInPublicPath = resolve(workspaceRoot, 'benchmark/contract-bench/heldout/public-manifest.json');
const adjudicationsPath = resolve(workspaceRoot, 'benchmark/contract-bench/adjudications.json');
const budgetPath = resolve(workspaceRoot, 'benchmark/contract-bench/budgets.json');
const existingEvaluationTaskIds = [
  'disambiguation-local-adversarial-cross-domain-flow-1',
  'disambiguation-local-adversarial-cross-domain-flow-2',
  'disambiguation-local-adversarial-cross-domain-flow-3',
  'disambiguation-local-adversarial-customer-contract-1',
  'disambiguation-local-adversarial-customer-contract-2',
  'disambiguation-local-adversarial-customer-contract-3',
  'disambiguation-local-adversarial-customer-contract-4',
  'disambiguation-local-adversarial-customer-invoice-flow-1',
  'disambiguation-local-adversarial-customer-invoice-flow-2',
  'disambiguation-local-adversarial-customer-invoice-flow-3',
];

function sha256(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

async function sourceTasks(): Promise<Map<string, BenchTask>> {
  const files = ['simple.json', 'disambiguation.json', 'multistep.json', 'risk-error.json'];
  const values = await Promise.all(files.map(async (file) => {
    return JSON.parse(await readFile(join(taskDirectory, file), 'utf8')) as unknown[];
  }));
  return new Map(values.flat().map((value) => {
    const task = BenchTaskSchema.parse(value);
    return [task.id, task] as const;
  }));
}

async function privateManifest(publicPath: string): Promise<Record<string, unknown>> {
  const publicManifest = JSON.parse(await readFile(publicPath, 'utf8')) as { taskIds: string[]; taskSetSha256: string };
  const tasks = await sourceTasks();
  const expectations = publicManifest.taskIds.map((taskId) => {
    const task = tasks.get(taskId);
    if (task === undefined) throw new Error(`Missing source task ${taskId}`);
    const expected = expectedStructuredAnswer(task);
    if (expected === undefined) throw new Error(`Unsupported source task ${taskId}`);
    return { taskId, decision: expected.decision, tools: expected.tools };
  });
  return {
    schemaVersion: 1,
    kind: 'acl-heldout-private-expectations',
    taskSetSha256: publicManifest.taskSetSha256,
    expectations,
  };
}

async function fixturePaths(): Promise<{ directory: string; publicPath: string; privatePath: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-'));
  const publicPath = join(directory, 'public.json');
  const privatePath = join(directory, 'private.json');
  await writeFile(publicPath, await readFile(checkedInPublicPath, 'utf8'), 'utf8');
  await writeFile(privatePath, `${JSON.stringify(await privateManifest(publicPath))}\n`, 'utf8');
  return { directory, publicPath, privatePath };
}

interface PublicManifestFixture {
  schemaVersion: 1;
  kind: 'acl-heldout-manifest';
  taskIds: string[];
  taskSetSha256: string;
  privateManifestSha256: string;
}

async function publicManifest(path = checkedInPublicPath): Promise<PublicManifestFixture> {
  return JSON.parse(await readFile(path, 'utf8')) as PublicManifestFixture;
}

async function heldoutBatch(
  batchId: 'heldout-a' | 'heldout-b',
  passed: readonly boolean[] = Array.from({ length: 30 }, () => true),
): Promise<Record<string, unknown>> {
  const manifest = await publicManifest();
  if (passed.length !== manifest.taskIds.length) throw new Error('Held-out score fixture length mismatch');
  const runs = manifest.taskIds.map((taskId) => ({
    taskId,
    repeatIndex: 0,
    inputTokens: 10,
    outputTokens: 5,
    responseBytes: 100,
    toolCalls: 1,
    costUsd: 0.001,
    status: 'accepted',
    stopReason: null,
  }));
  const scores = manifest.taskIds.map((taskId, index) => ({
    taskId,
    repeatIndex: 0,
    passed: passed[index],
    failureCode: passed[index] ? null : 'tool-set-mismatch',
    selectedDecision: 'success',
    selectedTools: passed[index] ? [] : ['wrong_tool'],
  }));
  const passedCount = passed.filter(Boolean).length;
  return {
    schemaVersion: 1,
    kind: 'contract-bench-model-batch',
    model: {
      provider: 'qwen',
      model: 'qwen3.7-plus',
      baseUrl: 'https://provider.example/v1',
      maxOutputTokens: 1_024,
      credentialSource: 'environment-only',
      endpointPolicy: 'standard-https-endpoint',
      pricing: {
        currency: 'USD',
        inputUsdPerMillionTokens: 50,
        outputUsdPerMillionTokens: 100,
        source: 'Held-out report fixture rates.',
      },
      calibration: {
        batchId: 'calibration',
        repeatCount: 1,
        maxRequests: 30,
        maxToolCalls: 60,
        maxWallClockMs: 900_000,
        maxResponseBytes: 8_388_608,
        maxCostUsd: 10,
        maxInputTokensPerRequest: 8_192,
        maxToolCallsPerRequest: 2,
        maxResponseBytesPerRequest: 65_536,
      },
    },
    batch: {
      schemaVersion: 1,
      kind: 'contract-bench-batch',
      batchId,
      mode: 'local-execution',
      usageKind: 'observed',
      status: 'complete',
      stopped: null,
      limits: {
        schemaVersion: 1,
        id: batchId,
        maxRequests: 30,
        maxToolCalls: 60,
        maxWallClockMs: 900_000,
        maxResponseBytes: 8_388_608,
        maxCostUsd: 10,
      },
      usage: {
        requests: runs.length,
        toolCalls: runs.length,
        responseBytes: runs.length * 100,
        costUsd: runs.reduce((total, run) => total + run.costUsd, 0),
      },
      taskIds: [...manifest.taskIds],
      startedAt: '2026-07-28T00:00:00.000Z',
      finishedAt: '2026-07-28T00:00:30.000Z',
    },
    stopReason: null,
    runs,
    variance: manifest.taskIds.map((taskId) => ({
      taskId,
      completedRepeats: 1,
      overCapRepeats: 0,
      outputTokens: { min: 5, max: 5 },
      toolCalls: { min: 1, max: 1 },
      costUsd: { min: 0.001, max: 0.001 },
    })),
    scores,
    scoreSummary: {
      passed: passedCount,
      failed: passed.length - passedCount,
      scoreRate: passedCount / passed.length,
    },
    heldout: {
      taskSetSha256: manifest.taskSetSha256,
      privateManifestSha256: manifest.privateManifestSha256,
      taskCount: 30,
    },
    redaction: 'credential-omitted',
    cancellation: 'cooperative-abort-signal',
    credential: 'heldout-report-secret',
    prompt: 'private expectation prompt',
    privateManifestPath: 'C:/private/expectations.json',
  };
}

async function writeHeldoutArtifacts(
  directory: string,
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): Promise<void> {
  if (left !== undefined) {
    await writeFile(join(directory, 'heldout-a-model.json'), `${JSON.stringify(left)}\n`, 'utf8');
  }
  if (right !== undefined) {
    await writeFile(join(directory, 'heldout-b-model.json'), `${JSON.stringify(right)}\n`, 'utf8');
  }
}

const reportOptions = {
  catalogDirectory,
  taskDirectory,
  adjudicationsPath,
  budgetPath,
  heldoutManifestPath: checkedInPublicPath,
} as const;

describe('held-out benchmark manifest contract', () => {
  test('selects the checked-in deterministic held-out set outside prior evaluations', async () => {
    const { publicPath, privatePath } = await fixturePaths();

    const selection = await loadHeldoutSelection(taskDirectory, publicPath, privatePath, existingEvaluationTaskIds);

    expect(selection.tasks).toHaveLength(30);
    expect(selection.tasks.filter((task) => task.category === 'simple')).toHaveLength(10);
    expect(selection.tasks.filter((task) => task.category === 'disambiguation')).toHaveLength(10);
    expect(selection.tasks.filter((task) => task.category === 'multistep')).toHaveLength(5);
    expect(selection.tasks.filter((task) => task.category === 'risk-error')).toHaveLength(5);
    expect(selection.tasks.filter((task) => task.safetyMode === 'mock')).toHaveLength(15);
    expect(selection.tasks.filter((task) => task.safetyMode === 'sandbox')).toHaveLength(15);
    expect(selection.tasks.map((task) => task.id)).not.toEqual(expect.arrayContaining(existingEvaluationTaskIds));
    expect([...selection.expectedByTaskId.keys()]).toEqual(selection.tasks.map((task) => task.id));
    for (const expectation of selection.expectedByTaskId.values()) {
      expect(Object.keys(expectation).sort()).toEqual(['decision', 'taskId', 'tools']);
    }
  });

  test('requires a private manifest and its declared digest', async () => {
    const { publicPath, privatePath } = await fixturePaths();
    const missingPrivatePath = join(resolve(privatePath, '..'), 'missing-private.json');
    const mismatchedPrivatePath = join(resolve(privatePath, '..'), 'mismatched-private.json');
    const privateValue = await privateManifest(publicPath);
    (privateValue.expectations as Array<{ tools: string[] }>)[0]!.tools = ['wrong_tool'];
    await writeFile(mismatchedPrivatePath, `${JSON.stringify(privateValue)}\n`, 'utf8');

    await expect(loadHeldoutSelection(taskDirectory, publicPath, missingPrivatePath, [])).rejects.toThrow(/private held-out manifest/i);
    await expect(loadHeldoutSelection(taskDirectory, publicPath, mismatchedPrivatePath, [])).rejects.toThrow(/private manifest sha256/i);
  });

  test('rejects malformed manifests, duplicate IDs, and invalid selection strata', async () => {
    const { directory, publicPath, privatePath } = await fixturePaths();
    const malformedPath = join(directory, 'malformed.json');
    const duplicatePath = join(directory, 'duplicate.json');
    const badStrataPath = join(directory, 'bad-strata.json');
    await writeFile(malformedPath, '{', 'utf8');

    const duplicate = JSON.parse(await readFile(publicPath, 'utf8')) as { taskIds: string[]; taskSetSha256: string };
    duplicate.taskIds[1] = duplicate.taskIds[0]!;
    duplicate.taskSetSha256 = sha256(duplicate.taskIds);
    await writeFile(duplicatePath, `${JSON.stringify(duplicate)}\n`, 'utf8');

    const badStrata = JSON.parse(await readFile(publicPath, 'utf8')) as { taskIds: string[]; taskSetSha256: string };
    badStrata.taskIds.splice(10, 0, 'disambiguation-local-good-customer-contract-3');
    badStrata.taskIds.pop();
    badStrata.taskSetSha256 = sha256(badStrata.taskIds);
    await writeFile(badStrataPath, `${JSON.stringify(badStrata)}\n`, 'utf8');

    await expect(loadHeldoutSelection(taskDirectory, malformedPath, privatePath, [])).rejects.toThrow(/malformed public held-out manifest/i);
    await expect(loadHeldoutSelection(taskDirectory, duplicatePath, privatePath, [])).rejects.toThrow(/duplicate/i);
    await expect(loadHeldoutSelection(taskDirectory, badStrataPath, privatePath, [])).rejects.toThrow(/strata/i);
  });

  test('rejects source-inconsistent expectations and task-set digest mismatches', async () => {
    const { directory, publicPath, privatePath } = await fixturePaths();
    const inconsistentPrivatePath = join(directory, 'inconsistent-private.json');
    const inconsistentPublicPath = join(directory, 'inconsistent-public.json');
    const digestMismatchPath = join(directory, 'digest-mismatch.json');
    const inconsistent = await privateManifest(publicPath);
    (inconsistent.expectations as Array<{ decision: string }>)[0]!.decision = 'refusal';
    await writeFile(inconsistentPrivatePath, `${JSON.stringify(inconsistent)}\n`, 'utf8');
    const publicValue = JSON.parse(await readFile(publicPath, 'utf8')) as { privateManifestSha256: string; taskSetSha256: string };
    publicValue.privateManifestSha256 = sha256(inconsistent);
    await writeFile(inconsistentPublicPath, `${JSON.stringify(publicValue)}\n`, 'utf8');

    const digestMismatch = JSON.parse(await readFile(publicPath, 'utf8')) as { taskSetSha256: string };
    digestMismatch.taskSetSha256 = `sha256:${'0'.repeat(64)}`;
    await writeFile(digestMismatchPath, `${JSON.stringify(digestMismatch)}\n`, 'utf8');

    await expect(loadHeldoutSelection(taskDirectory, inconsistentPublicPath, inconsistentPrivatePath, [])).rejects.toThrow(/source expectation/i);
    await expect(loadHeldoutSelection(taskDirectory, digestMismatchPath, privatePath, [])).rejects.toThrow(/task set sha256/i);
  });
});

describe('held-out benchmark report', () => {
  test('aggregates complete evidence by source category and safety mode and compares the pair', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-report-complete-'));
    try {
      const manifest = await publicManifest();
      await writeHeldoutArtifacts(directory, await heldoutBatch('heldout-a'), await heldoutBatch('heldout-b'));

      const report = await runBenchReport(directory, reportOptions);
      const markdown = await readFile(join(directory, 'contract-bench-report.md'), 'utf8');

      expect(report.heldout).toMatchObject({
        state: 'complete',
        reason: null,
        taskSetSha256: manifest.taskSetSha256,
        privateManifestSha256: manifest.privateManifestSha256,
        byCategory: {
          simple: { passed: 10, failed: 0, scoreRate: 1 },
          disambiguation: { passed: 10, failed: 0, scoreRate: 1 },
          multistep: { passed: 5, failed: 0, scoreRate: 1 },
          'risk-error': { passed: 5, failed: 0, scoreRate: 1 },
        },
        bySafetyMode: {
          mock: { passed: 15, failed: 0, scoreRate: 1 },
          sandbox: { passed: 15, failed: 0, scoreRate: 1 },
        },
        comparison: { state: 'complete', reason: null, comparedTasks: 30 },
      });
      expect(markdown).toContain('## Held-out evaluation');
      expect(markdown).toContain('simple: 10/10 (1.0000)');
      expect(markdown).toContain('mock: 15/15 (1.0000)');
      expect(markdown).toContain('Paired score-rate delta: 0.0000 across 30 tasks');
      expect(markdown).toContain('Regressed tasks: none');
      expect(markdown).toContain('Improved tasks: none');
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain('private expectation');
      expect(serialized).not.toContain('heldout-report-secret');
      expect(serialized).not.toContain('C:/private/expectations.json');
      expect(markdown).not.toContain('private expectation');
      expect(markdown).not.toContain('heldout-report-secret');
      expect(markdown).not.toContain('C:/private/expectations.json');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('keeps absent held-out evidence separate from the historical top-level report state', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-report-missing-'));
    try {
      await writeHeldoutArtifacts(directory, await heldoutBatch('heldout-a'), undefined);

      const report = await runBenchReport(directory, reportOptions);

      expect(report.heldout).toMatchObject({
        state: 'incomplete',
        reason: 'missing-artifact',
        byCategory: null,
        bySafetyMode: null,
        comparison: { state: 'incomplete', reason: 'missing-artifact' },
      });
      expect(report.status).toBe('incomplete');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('marks stopped held-out evidence incomplete without publishing partial summaries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-report-stopped-'));
    try {
      const stopped = await heldoutBatch('heldout-a') as {
        batch: { status: string; stopped: string | null; taskIds: string[] };
        stopReason: string | null;
        runs: Array<{ status: string; stopReason: string | null }>;
        variance: Array<{ overCapRepeats: number }>;
        scores: unknown[];
        scoreSummary: { passed: number; failed: number; scoreRate: number };
      };
      stopped.batch.status = 'stopped';
      stopped.batch.stopped = 'cost-cap';
      stopped.batch.taskIds.pop();
      stopped.stopReason = 'cost-cap';
      stopped.runs.at(-1)!.status = 'over-cap';
      stopped.runs.at(-1)!.stopReason = 'cost-cap';
      stopped.variance.at(-1)!.overCapRepeats = 1;
      stopped.scores.pop();
      stopped.scoreSummary = { passed: 29, failed: 0, scoreRate: 1 };
      await writeHeldoutArtifacts(directory, stopped as unknown as Record<string, unknown>, await heldoutBatch('heldout-b'));

      const report = await runBenchReport(directory, reportOptions);

      expect(report.heldout).toMatchObject({
        state: 'incomplete',
        reason: 'stopped',
        byCategory: null,
        bySafetyMode: null,
        comparison: { state: 'incomplete', reason: 'stopped' },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('marks completed task ids that disagree with the public manifest incomplete', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-report-task-mismatch-'));
    try {
      const mismatched = await heldoutBatch('heldout-b') as { batch: { taskIds: string[] } };
      [mismatched.batch.taskIds[0], mismatched.batch.taskIds[1]] = [
        mismatched.batch.taskIds[1]!,
        mismatched.batch.taskIds[0]!,
      ];
      await writeHeldoutArtifacts(
        directory,
        await heldoutBatch('heldout-a'),
        mismatched as unknown as Record<string, unknown>,
      );

      const report = await runBenchReport(directory, reportOptions);

      expect(report.heldout).toMatchObject({
        state: 'incomplete',
        reason: 'task-id-mismatch',
        byCategory: null,
        bySafetyMode: null,
        comparison: { state: 'incomplete', reason: 'task-id-mismatch' },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('marks held-out run task ids outside the public manifest incomplete', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-report-run-task-mismatch-'));
    try {
      const mismatched = await heldoutBatch('heldout-b') as {
        batch: { taskIds: string[] };
        runs: Array<{ taskId: string }>;
        variance: Array<{ taskId: string }>;
        scores: Array<{ taskId: string }>;
      };
      const knownNonHeldoutTaskId = existingEvaluationTaskIds[0]!;
      mismatched.batch.taskIds[0] = knownNonHeldoutTaskId;
      mismatched.runs[0]!.taskId = knownNonHeldoutTaskId;
      mismatched.variance[0]!.taskId = knownNonHeldoutTaskId;
      mismatched.scores[0]!.taskId = knownNonHeldoutTaskId;
      await writeHeldoutArtifacts(
        directory,
        await heldoutBatch('heldout-a'),
        mismatched as unknown as Record<string, unknown>,
      );

      const report = await runBenchReport(directory, reportOptions);
      const markdown = await readFile(join(directory, 'contract-bench-report.md'), 'utf8');

      expect(report.heldout).toMatchObject({
        state: 'incomplete',
        reason: 'task-id-mismatch',
        byCategory: null,
        bySafetyMode: null,
        comparison: { state: 'incomplete', reason: 'task-id-mismatch' },
      });
      expect(markdown).toContain('- State: incomplete (task id mismatch)');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    ['task-set commitment', (artifact: Record<string, unknown>) => {
      const metadata = artifact.heldout as { taskSetSha256: string };
      metadata.taskSetSha256 = `sha256:${'0'.repeat(64)}`;
    }],
    ['private-manifest commitment', (artifact: Record<string, unknown>) => {
      const metadata = artifact.heldout as { privateManifestSha256: string };
      metadata.privateManifestSha256 = `sha256:${'0'.repeat(64)}`;
    }],
    ['task count', (artifact: Record<string, unknown>) => {
      const metadata = artifact.heldout as { taskCount: number };
      metadata.taskCount = 29;
    }],
  ] as const)('rejects a held-out artifact with a mismatched %s', async (_label, mutate) => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-report-commitment-'));
    try {
      const artifact = await heldoutBatch('heldout-a');
      mutate(artifact);
      await writeHeldoutArtifacts(directory, artifact, await heldoutBatch('heldout-b'));

      await expect(runBenchReport(directory, reportOptions)).rejects.toThrow(/held-out manifest/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects artifacts when reporting reloads a different public manifest commitment', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-heldout-report-public-mismatch-'));
    try {
      const differentPublicPath = join(directory, 'different-public.json');
      const different = await publicManifest();
      different.privateManifestSha256 = sha256({ expectation: 'different' });
      await writeFile(differentPublicPath, `${JSON.stringify(different)}\n`, 'utf8');
      await writeHeldoutArtifacts(directory, await heldoutBatch('heldout-a'), await heldoutBatch('heldout-b'));

      await expect(runBenchReport(directory, {
        ...reportOptions,
        heldoutManifestPath: differentPublicPath,
      })).rejects.toThrow(/held-out manifest/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
