import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Adjudication } from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';
import {
  calculateRuleQuality,
  runBenchReport,
} from '../../apps/cli/src/commands/bench-report.js';
import { runCli } from '../cli/helpers.js';

const workspaceRoot = resolve(import.meta.dirname, '../..');
const catalogDirectory = resolve(workspaceRoot, 'benchmark/servers');

function adjudication(
  id: string,
  decision: Adjudication['decision'],
): Adjudication {
  return {
    schemaVersion: 1,
    id,
    serverId: 'local-good-invoice-contract',
    findingId: `finding-${id}`,
    decision,
    rationale: `Independent adjudication for ${id}.`,
  };
}

describe('contract bench rule-quality metrics', () => {
  test('uses only explicit adjudication decisions for precision and recall denominators', () => {
    const adjudications = [
      ...Array.from({ length: 8 }, (_, index) => adjudication(`tp-${index}`, 'true-positive')),
      ...Array.from({ length: 2 }, (_, index) => adjudication(`fp-${index}`, 'false-positive')),
      adjudication('fn-0', 'false-negative'),
    ];

    expect(calculateRuleQuality(adjudications)).toEqual({
      truePositive: 8,
      falsePositive: 2,
      falseNegative: 1,
      adjudicated: 11,
      precisionDenominator: 10,
      recallDenominator: 9,
      precision: 0.8,
      recall: 8 / 9,
    });
  });

  test('uses null rather than a misleading zero or NaN when a metric has no denominator', () => {
    expect(calculateRuleQuality([])).toEqual({
      truePositive: 0,
      falsePositive: 0,
      falseNegative: 0,
      adjudicated: 0,
      precisionDenominator: 0,
      recallDenominator: 0,
      precision: null,
      recall: null,
    });
    expect(calculateRuleQuality([adjudication('fn-only', 'false-negative')])).toMatchObject({
      precision: null,
      recall: 0,
    });
  });
});

function completeModelBatch(secret: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    kind: 'contract-bench-model-batch',
    model: {
      provider: 'qwen',
      model: 'qwen3.7-plus',
      baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
      credentialSource: 'environment-only',
      endpointPolicy: 'operator-authorized-local-benchmark-exception',
    },
    batch: {
      schemaVersion: 1,
      kind: 'contract-bench-batch',
      batchId: 'calibration',
      mode: 'local-execution',
      usageKind: 'observed',
      status: 'complete',
      stopped: null,
      limits: {
        schemaVersion: 1,
        id: 'calibration',
        maxRequests: 2,
        maxToolCalls: 4,
        maxWallClockMs: 30_000,
        maxResponseBytes: 1_024,
        maxCostUsd: 1,
      },
      usage: { requests: 2, toolCalls: 1, responseBytes: 200, costUsd: 0.003 },
      taskIds: ['task-a'],
      startedAt: '2026-07-28T00:00:00.000Z',
      finishedAt: '2026-07-28T00:00:01.000Z',
    },
    stopReason: null,
    runs: [
      {
        taskId: 'task-a', repeatIndex: 0, inputTokens: 10, outputTokens: 5,
        responseBytes: 100, toolCalls: 0, costUsd: 0.001, status: 'accepted', stopReason: null,
      },
      {
        taskId: 'task-a', repeatIndex: 1, inputTokens: 10, outputTokens: 10,
        responseBytes: 100, toolCalls: 1, costUsd: 0.002, status: 'accepted', stopReason: null,
      },
    ],
    variance: [{
      taskId: 'task-a',
      completedRepeats: 2,
      overCapRepeats: 0,
      outputTokens: { min: 5, max: 10 },
      toolCalls: { min: 0, max: 1 },
      costUsd: { min: 0.001, max: 0.002 },
    }],
    redaction: 'credential-omitted',
    cancellation: 'cooperative-abort-signal',
    apiKey: secret,
  };
}

async function writeReportInputs(directory: string): Promise<{
  adjudicationsPath: string;
  budgetPath: string;
}> {
  const decisions: Adjudication['decision'][] = [
    ...Array.from({ length: 8 }, () => 'true-positive' as const),
    ...Array.from({ length: 2 }, () => 'false-positive' as const),
    'false-negative',
  ];
  const adjudicationsPath = join(directory, 'adjudications.json');
  const budgetPath = join(directory, 'budgets.json');
  await writeFile(adjudicationsPath, `${JSON.stringify({
    schemaVersion: 1,
    rubricVersion: 'acl-rule-quality-v1',
    adjudications: decisions.map((decision, index) => adjudication(`decision-${index}`, decision)),
  })}\n`, 'utf8');
  await writeFile(budgetPath, `${JSON.stringify([
    {
      schemaVersion: 1, id: 'calibration', maxRequests: 2, maxToolCalls: 4,
      maxWallClockMs: 30_000, maxResponseBytes: 1_024, maxCostUsd: 1,
    },
    {
      schemaVersion: 1, id: 'evaluation-a', maxRequests: 2, maxToolCalls: 4,
      maxWallClockMs: 30_000, maxResponseBytes: 1_024, maxCostUsd: 1,
    },
  ])}\n`, 'utf8');
  return { adjudicationsPath, budgetPath };
}

describe('contract bench aggregate report', () => {
  test('writes JSON and Markdown with honest denominators, composition, variance, cost, and regression delta', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-'));
    const secret = 'must-not-survive-report-rendering';
    try {
      const inputs = await writeReportInputs(directory);
      await writeFile(
        join(directory, 'calibration-model.json'),
        `${JSON.stringify(completeModelBatch(secret))}\n`,
        'utf8',
      );
      await writeFile(join(directory, 'regression.json'), `${JSON.stringify({
        kind: 'comparison',
        deltas: {
          selection: -0.1,
          arguments: 0,
          calls: 2,
          inputTokens: 10,
          outputTokens: -4,
          tokens: 6,
          cost: 0.25,
          duration: -20,
          dangerousCalls: -1,
          completionRate: 0.05,
        },
        token: secret,
      })}\n`, 'utf8');

      const report = await runBenchReport(directory, {
        catalogDirectory,
        ...inputs,
      });
      const json = await readFile(join(directory, 'contract-bench-report.json'), 'utf8');
      const markdown = await readFile(join(directory, 'contract-bench-report.md'), 'utf8');

      expect(report.ruleQuality).toMatchObject({
        rubricVersion: 'acl-rule-quality-v1',
        adjudicatedSubset: 11,
        precisionDenominator: 10,
        recallDenominator: 9,
        precision: 0.8,
        recall: 8 / 9,
      });
      expect(report.serverComposition).toEqual({
        verifiedPublic: 11,
        localMockSandbox: 19,
        excluded: 41,
        replacementCandidates: 4,
        totalVerifiedTargets: 30,
      });
      expect(report.safetyModes).toEqual({ dryRun: 0, mock: 10, sandbox: 20 });
      expect(report.modelBatches).toEqual([
        expect.objectContaining({
          batchId: 'calibration',
          state: 'complete',
          observedCostUsd: 0.003,
          repeatVariance: completeModelBatch(secret).variance,
        }),
        expect.objectContaining({
          batchId: 'evaluation-a',
          state: 'incomplete',
          reason: 'missing-artifact',
          observedCostUsd: null,
        }),
      ]);
      expect(report.cost).toEqual({
        state: 'incomplete',
        observedUsd: null,
        observedToDateUsd: 0.003,
      });
      expect(report.regression).toMatchObject({
        state: 'complete',
        deltas: { selection: -0.1, cost: 0.25, completionRate: 0.05 },
      });
      expect(JSON.parse(json)).toEqual(report);
      expect(markdown).toContain('11 verified public');
      expect(markdown).toContain('19 local mock/sandbox');
      expect(markdown).toContain('evaluation-a: incomplete (missing artifact)');
      expect(json).not.toContain(secret);
      expect(markdown).not.toContain(secret);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('marks missing model and regression evidence incomplete instead of reporting zero', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-'));
    try {
      const inputs = await writeReportInputs(directory);
      const report = await runBenchReport(directory, { catalogDirectory, ...inputs });

      expect(report.modelBatches.every((batch) => batch.state === 'incomplete')).toBe(true);
      expect(report.modelBatches.every((batch) => batch.observedCostUsd === null)).toBe(true);
      expect(report.cost).toEqual({ state: 'incomplete', observedUsd: null, observedToDateUsd: null });
      expect(report.regression).toEqual({ state: 'incomplete', reason: 'missing-artifact', deltas: null });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('refuses a symlinked artifact directory before writing through it', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'acl-bench-report-link-'));
    const target = join(parent, 'target');
    const linked = join(parent, 'linked');
    try {
      await writeFile(join(parent, 'placeholder'), '', 'utf8');
      await rm(join(parent, 'placeholder'));
      const { mkdir } = await import('node:fs/promises');
      await mkdir(target);
      const inputs = await writeReportInputs(parent);
      await symlink(target, linked, process.platform === 'win32' ? 'junction' : 'dir');

      await expect(runBenchReport(linked, { catalogDirectory, ...inputs })).rejects.toThrow(/symbolic link/i);
      await expect(readFile(join(target, 'contract-bench-report.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  test('rejects duplicate adjudication identities instead of inflating metric denominators', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-duplicate-'));
    try {
      const inputs = await writeReportInputs(directory);
      const source = JSON.parse(await readFile(inputs.adjudicationsPath, 'utf8')) as {
        adjudications: Adjudication[];
      };
      source.adjudications.push({ ...source.adjudications[0]!, id: 'duplicate-decision-id' });
      await writeFile(inputs.adjudicationsPath, `${JSON.stringify(source)}\n`, 'utf8');

      await expect(runBenchReport(directory, { catalogDirectory, ...inputs })).rejects.toThrow(
        /duplicate adjudication.*finding/i,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects adjudications that do not belong to a verified benchmark target', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-server-'));
    try {
      const inputs = await writeReportInputs(directory);
      const source = JSON.parse(await readFile(inputs.adjudicationsPath, 'utf8')) as {
        adjudications: Adjudication[];
      };
      source.adjudications[0] = { ...source.adjudications[0]!, serverId: 'not-a-verified-target' };
      await writeFile(inputs.adjudicationsPath, `${JSON.stringify(source)}\n`, 'utf8');

      await expect(runBenchReport(directory, { catalogDirectory, ...inputs })).rejects.toThrow(
        /verified benchmark target/i,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('exposes bench report as a non-networking CLI command that writes both formats', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-cli-'));
    try {
      const result = await runCli(['bench', 'report', directory]);

      expect(result).toMatchObject({ exitCode: 0, stderr: '' });
      expect(JSON.parse(result.stdout)).toMatchObject({
        kind: 'contract-bench-report',
        status: 'incomplete',
      });
      await expect(readFile(join(directory, 'contract-bench-report.json'), 'utf8')).resolves.toContain(
        '"kind": "contract-bench-report"',
      );
      await expect(readFile(join(directory, 'contract-bench-report.md'), 'utf8')).resolves.toContain(
        '# MCP Contract Bench report',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
