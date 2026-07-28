import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Adjudication } from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';
import {
  calculateRuleQuality,
  runBenchReport,
} from '../../apps/cli/src/commands/bench-report.js';
import { runBenchModel } from '../../apps/cli/src/commands/bench.js';
import { runCli } from '../cli/helpers.js';

const workspaceRoot = resolve(import.meta.dirname, '../..');
const catalogDirectory = resolve(workspaceRoot, 'benchmark/servers');
const taskDirectory = resolve(workspaceRoot, 'benchmark/contract-bench/tasks');
const calibrationTaskIds = [
  'disambiguation-mukunda-agentcast-1',
  'disambiguation-mukunda-agentcast-2',
  'disambiguation-mukunda-agentcast-3',
  'disambiguation-mukunda-agentfit-1',
  'disambiguation-mukunda-agentfit-2',
  'disambiguation-mukunda-agentfit-3',
  'disambiguation-mukunda-agentguard-1',
  'disambiguation-mukunda-agentguard-2',
  'disambiguation-mukunda-agentguard-3',
  'disambiguation-mukunda-agentsnap-1',
] as const;
const evaluationTaskIds = [
  'disambiguation-local-adversarial-cross-domain-flow-1',
  'disambiguation-local-adversarial-cross-domain-flow-2',
] as const;

type EvidenceReference =
  | {
    type: 'emitted-finding';
    path: string;
    sha256: string;
    findingId: string;
  }
  | {
    type: 'manual-contract-observation';
    path: string;
    sha256: string;
    observationId: string;
  };

function adjudication(
  id: string,
  decision: Adjudication['decision'],
  evidence?: EvidenceReference,
): Adjudication {
  return {
    schemaVersion: 1,
    id,
    serverId: 'local-good-invoice-contract',
    findingId: `finding-${id}`,
    decision,
    rationale: `Independent adjudication for ${id}.`,
    ...(evidence === undefined ? {} : { evidence }),
  } as Adjudication;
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
  const runs = calibrationTaskIds.map((taskId) => ({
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
  return {
    schemaVersion: 1,
    kind: 'contract-bench-model-batch',
    model: {
      provider: 'qwen',
      model: 'qwen3.7-plus',
      baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
      maxOutputTokens: 1_024,
      credentialSource: 'environment-only',
      endpointPolicy: 'operator-authorized-local-benchmark-exception',
      pricing: {
        currency: 'USD',
        inputUsdPerMillionTokens: 50,
        outputUsdPerMillionTokens: 100,
        source: 'Operator-approved test fixture rates.',
      },
      calibration: {
        batchId: 'calibration', repeatCount: 1, maxRequests: 10, maxToolCalls: 20,
        maxWallClockMs: 30_000, maxResponseBytes: 1_048_576, maxCostUsd: 1,
        maxInputTokensPerRequest: 8_192, maxToolCallsPerRequest: 2,
        maxResponseBytesPerRequest: 65_536,
      },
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
        maxRequests: 10,
        maxToolCalls: 20,
        maxWallClockMs: 30_000,
        maxResponseBytes: 1_048_576,
        maxCostUsd: 1,
      },
      usage: { requests: 10, toolCalls: 10, responseBytes: 1_000, costUsd: 0.01 },
      taskIds: [...calibrationTaskIds],
      startedAt: '2026-07-28T00:00:00.000Z',
      finishedAt: '2026-07-28T00:00:01.000Z',
    },
    stopReason: null,
    runs,
    variance: calibrationTaskIds.map((taskId) => ({
      taskId,
      completedRepeats: 1,
      overCapRepeats: 0,
      outputTokens: { min: 5, max: 5 },
      toolCalls: { min: 1, max: 1 },
      costUsd: { min: 0.001, max: 0.001 },
    })),
    redaction: 'credential-omitted',
    cancellation: 'cooperative-abort-signal',
    apiKey: secret,
  };
}

function completeEvaluationBatch(
  batchId: 'evaluation-a' | 'evaluation-b',
  passed: readonly boolean[],
): Record<string, unknown> {
  const artifact = completeModelBatch('redacted') as {
    model: { calibration: { maxRequests: number } };
    batch: {
      batchId: string;
      limits: Record<string, unknown>;
      usage: Record<string, unknown>;
      taskIds: string[];
    };
    runs: Array<Record<string, unknown>>;
    variance: Array<Record<string, unknown>>;
    scores?: Array<Record<string, unknown>>;
    scoreSummary?: Record<string, unknown>;
  };
  const taskIds = [...evaluationTaskIds.slice(0, passed.length)];
  artifact.model.calibration.maxRequests = passed.length;
  artifact.batch.batchId = batchId;
  artifact.batch.limits = {
    schemaVersion: 1,
    id: batchId,
    maxRequests: passed.length,
    maxToolCalls: 4,
    maxWallClockMs: 30_000,
    maxResponseBytes: 1_024,
    maxCostUsd: 1,
  };
  artifact.batch.usage = {
    requests: passed.length,
    toolCalls: passed.length,
    responseBytes: passed.length * 100,
    costUsd: passed.length * 0.001,
  };
  artifact.batch.taskIds = taskIds;
  artifact.runs = artifact.runs.slice(0, passed.length).map((run, index) => ({ ...run, taskId: taskIds[index] }));
  artifact.variance = artifact.variance.slice(0, passed.length).map((variance, index) => ({
    ...variance,
    taskId: taskIds[index],
  }));
  const expectedTools = [['invoice_create'], ['report_generate']] as const;
  artifact.scores = taskIds.map((taskId, index) => ({
    taskId,
    repeatIndex: 0,
    passed: passed[index],
    failureCode: passed[index] ? null : 'tool-set-mismatch',
    selectedDecision: 'success',
    expectedTools: expectedTools[index],
    selectedTools: passed[index] ? expectedTools[index] : ['wrong_tool'],
  }));
  const passedCount = passed.filter(Boolean).length;
  artifact.scoreSummary = { passed: passedCount, failed: passed.length - passedCount, scoreRate: passedCount / passed.length };
  return artifact;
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
  const evidencePath = join(directory, 'local-inspection-evidence.json');
  const evidence = {
    schemaVersion: 1,
    kind: 'acl-local-inspection-evidence',
    targetIds: ['local-good-invoice-contract'],
    sourceRevision: '122099884818db3810fa4022d33beaaf49a86ea8',
    contractHash: 'sha256:db305379bbbf88b491054114687cc005a3c126cd2abda3dd62f0463dd449ab63',
    findings: decisions.slice(0, -1).map((_decision, index) => ({
      findingId: `invoice_send:test-rule-${index}`,
      tool: 'invoice_send',
      ruleId: `test-rule-${index}`,
    })),
    observations: [{
      observationId: 'observation-decision-10',
      findingId: 'invoice_send:destructive-hint-dry-run-conflict',
      tool: 'invoice_send',
      ruleId: 'destructive-hint-dry-run-conflict',
      predicate: 'destructive-hint-conflicts-with-local-dry-run',
      contract: {
        description: 'Delivers the invoice only as a local dry-run preview and returns the unsent result.',
        annotations: { destructiveHint: true },
        outputSchema: {
          type: 'object',
          properties: { dryRun: { type: 'boolean' }, sent: { type: 'boolean' } },
        },
      },
    }],
  };
  const evidenceSource = `${JSON.stringify(evidence)}\n`;
  const evidenceHash = `sha256:${createHash('sha256').update(JSON.stringify(evidence)).digest('hex')}`;
  await writeFile(evidencePath, evidenceSource, 'utf8');
  await writeFile(adjudicationsPath, `${JSON.stringify({
    schemaVersion: 1,
    rubricVersion: 'acl-rule-quality-v1',
    adjudications: decisions.map((decision, index) => ({
      ...adjudication(
        `decision-${index}`,
        decision,
        decision === 'false-negative'
          ? {
            type: 'manual-contract-observation',
            path: 'local-inspection-evidence.json',
            sha256: evidenceHash,
            observationId: `observation-decision-${index}`,
          }
          : {
            type: 'emitted-finding',
            path: 'local-inspection-evidence.json',
            sha256: evidenceHash,
            findingId: `invoice_send:test-rule-${index}`,
          },
      ),
      findingId: decision === 'false-negative'
        ? 'invoice_send:destructive-hint-dry-run-conflict'
        : `invoice_send:test-rule-${index}`,
    })),
  })}\n`, 'utf8');
  await writeFile(budgetPath, `${JSON.stringify([
    {
      schemaVersion: 1, id: 'calibration', maxRequests: 12, maxToolCalls: 24,
      maxWallClockMs: 30_000, maxResponseBytes: 1_048_576, maxCostUsd: 1,
    },
    {
      schemaVersion: 1, id: 'evaluation-a', maxRequests: 2, maxToolCalls: 4,
      maxWallClockMs: 30_000, maxResponseBytes: 1_024, maxCostUsd: 1,
    },
  ])}\n`, 'utf8');
  return { adjudicationsPath, budgetPath };
}

interface InspectionEvidenceFixture {
  targetIds: string[];
  findings: Array<{ findingId: string; tool: string; ruleId: string }>;
}

interface AdjudicationFileFixture {
  adjudications: Array<{
    serverId: string;
    evidence: EvidenceReference;
  }>;
}

async function rewriteInspectionEvidence(
  directory: string,
  adjudicationsPath: string,
  mutate: (
    evidence: InspectionEvidenceFixture,
    adjudications: AdjudicationFileFixture['adjudications'],
  ) => void,
): Promise<void> {
  const evidencePath = join(directory, 'local-inspection-evidence.json');
  const evidence = JSON.parse(await readFile(evidencePath, 'utf8')) as InspectionEvidenceFixture;
  const adjudicationFile = JSON.parse(
    await readFile(adjudicationsPath, 'utf8'),
  ) as AdjudicationFileFixture;
  mutate(evidence, adjudicationFile.adjudications);
  const evidenceHash = `sha256:${createHash('sha256').update(JSON.stringify(evidence)).digest('hex')}`;
  for (const decision of adjudicationFile.adjudications) decision.evidence.sha256 = evidenceHash;
  await writeFile(evidencePath, `${JSON.stringify(evidence)}\n`, 'utf8');
  await writeFile(adjudicationsPath, `${JSON.stringify(adjudicationFile)}\n`, 'utf8');
}

describe('contract bench aggregate report', () => {
  test('accepts runner scores that fall back from an empty tool and reject empty tool names', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-score-roundtrip-'));
    try {
      const copiedTaskDirectory = join(directory, 'tasks');
      await cp(taskDirectory, copiedTaskDirectory, { recursive: true });
      const disambiguationPath = join(copiedTaskDirectory, 'disambiguation.json');
      const tasks = JSON.parse(await readFile(disambiguationPath, 'utf8')) as Array<{
        id: string;
        assertions: unknown[];
      }>;
      const fallbackTask = tasks.find((task) => task.id === evaluationTaskIds[0]);
      const invalidTask = tasks.find((task) => task.id === evaluationTaskIds[1]);
      if (fallbackTask === undefined || invalidTask === undefined) throw new Error('Evaluation task fixture is missing');
      fallbackTask.assertions = [{ type: 'tool-selection', tool: '', tools: ['invoice_create'] }];
      invalidTask.assertions = [{ type: 'tool-selection', tool: '', tools: [''] }];
      await writeFile(disambiguationPath, `${JSON.stringify(tasks)}\n`, 'utf8');

      const inputs = await writeReportInputs(directory);
      const budgets = JSON.parse(await readFile(inputs.budgetPath, 'utf8')) as Array<{
        id: string;
        maxResponseBytes: number;
      }>;
      const evaluationBudget = budgets.find((entry) => entry.id === 'evaluation-a');
      if (evaluationBudget === undefined) throw new Error('Evaluation budget fixture is missing');
      evaluationBudget.maxResponseBytes = 2_048;
      await writeFile(
        inputs.budgetPath,
        `${JSON.stringify([evaluationBudget])}\n`,
        'utf8',
      );
      const modelPath = join(directory, 'qwen.local.json');
      await writeFile(modelPath, `${JSON.stringify({
        schemaVersion: 1,
        provider: 'qwen',
        model: 'qwen3.7-plus',
        baseUrl: 'https://provider.example/v1',
        apiKeyEnv: 'ACL_BENCH_QWEN_API_KEY',
        exampleOnly: false,
        maxOutputTokens: 1_024,
        pricing: {
          currency: 'USD',
          inputUsdPerMillionTokens: 1,
          outputUsdPerMillionTokens: 1,
          source: 'Roundtrip test fixture rates.',
        },
        calibration: {
          batchId: 'calibration', repeatCount: 1, maxRequests: 2, maxToolCalls: 4,
          maxWallClockMs: 30_000, maxResponseBytes: 2_048, maxCostUsd: 1,
          maxInputTokensPerRequest: 8_192, maxToolCallsPerRequest: 2,
          maxResponseBytesPerRequest: 1_024,
        },
      })}\n`, 'utf8');

      const modelBatch = await runBenchModel(catalogDirectory, {
        batch: 'evaluation-a',
        taskDirectory: copiedTaskDirectory,
        budgetPath: inputs.budgetPath,
        outputDirectory: directory,
        modelPath,
        environment: { ACL_BENCH_QWEN_API_KEY: 'roundtrip-test-secret' },
        operation: async ({ task }) => ({
          inputTokens: 1,
          outputTokens: 1,
          responseBytes: 1,
          toolCalls: 0,
          answer: {
            decision: 'success',
            tools: task.id === evaluationTaskIds[0] ? ['invoice_create'] : [],
            reason: 'Roundtrip test answer.',
          },
        }),
      });

      expect(modelBatch.scores).toEqual([
        expect.objectContaining({
          taskId: evaluationTaskIds[0],
          passed: true,
          failureCode: null,
          expectedTools: ['invoice_create'],
        }),
        expect.objectContaining({
          taskId: evaluationTaskIds[1],
          passed: false,
          failureCode: 'unsupported-task-assertion',
          expectedTools: [],
        }),
      ]);
      await expect(runBenchReport(directory, {
        catalogDirectory,
        taskDirectory: copiedTaskDirectory,
        ...inputs,
      })).resolves.toMatchObject({
        modelBatches: [
          expect.objectContaining({
            batchId: 'evaluation-a',
            score: expect.objectContaining({ passed: 1, failed: 1, scoreRate: 0.5 }),
          }),
        ],
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    {
      name: 'unsupported-task-assertion on a supported task',
      mutate: (score: Record<string, unknown>) => {
        score.passed = false;
        score.failureCode = 'unsupported-task-assertion';
        score.selectedDecision = null;
        score.selectedTools = [];
      },
      error: /unsupported-task-assertion.*supported task/i,
    },
    {
      name: 'decision-mismatch when the decisions agree',
      mutate: (score: Record<string, unknown>) => {
        score.passed = false;
        score.failureCode = 'decision-mismatch';
        score.selectedDecision = 'success';
        score.selectedTools = [];
      },
      error: /decision-mismatch.*decisions agree/i,
    },
    {
      name: 'tool-set-mismatch when the tool sets agree',
      mutate: (score: Record<string, unknown>) => {
        score.passed = false;
        score.failureCode = 'tool-set-mismatch';
        score.selectedDecision = 'success';
        score.selectedTools = score.expectedTools;
      },
      error: /tool-set-mismatch.*tool sets agree/i,
    },
    {
      name: 'malformed-answer with a structured decision',
      mutate: (score: Record<string, unknown>) => {
        score.passed = false;
        score.failureCode = 'malformed-answer';
        score.selectedDecision = 'success';
        score.selectedTools = [];
      },
      error: /malformed-answer.*structured decision/i,
    },
    {
      name: 'selected tools outside localeCompare en order',
      mutate: (score: Record<string, unknown>) => {
        score.passed = false;
        score.failureCode = 'tool-set-mismatch';
        score.selectedDecision = 'success';
        score.selectedTools = ['z', 'ä'];
      },
      error: /selected tools are not sorted/i,
    },
  ])('rejects false score evidence: $name', async ({ mutate, error }) => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-score-evidence-'));
    try {
      const inputs = await writeReportInputs(directory);
      await writeFile(join(directory, 'calibration-model.json'), `${JSON.stringify(completeModelBatch('redacted'))}\n`, 'utf8');
      const evaluation = completeEvaluationBatch('evaluation-a', [true]) as {
        scores: Array<Record<string, unknown>>;
      };
      mutate(evaluation.scores[0]!);
      evaluation.scoreSummary = { passed: 0, failed: 1, scoreRate: 0 };
      await writeFile(join(directory, 'evaluation-a-model.json'), `${JSON.stringify(evaluation)}\n`, 'utf8');

      await expect(runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs })).rejects.toThrow(error);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('keeps score regression incomplete when validated evaluation task ids differ', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-score-mismatch-'));
    try {
      const inputs = await writeReportInputs(directory);
      const budgets = JSON.parse(await readFile(inputs.budgetPath, 'utf8')) as Array<Record<string, unknown>>;
      budgets.push({
        schemaVersion: 1, id: 'evaluation-b', maxRequests: 2, maxToolCalls: 4,
        maxWallClockMs: 30_000, maxResponseBytes: 1_024, maxCostUsd: 1,
      });
      budgets.push(
        {
          schemaVersion: 1, id: 'heldout-a', maxRequests: 30, maxToolCalls: 60,
          maxWallClockMs: 900_000, maxResponseBytes: 8_388_608, maxCostUsd: 10,
        },
        {
          schemaVersion: 1, id: 'heldout-b', maxRequests: 30, maxToolCalls: 60,
          maxWallClockMs: 900_000, maxResponseBytes: 8_388_608, maxCostUsd: 10,
        },
      );
      await writeFile(inputs.budgetPath, `${JSON.stringify(budgets)}\n`, 'utf8');
      await writeFile(join(directory, 'calibration-model.json'), `${JSON.stringify(completeModelBatch('redacted'))}\n`, 'utf8');
      await writeFile(join(directory, 'evaluation-a-model.json'), `${JSON.stringify(completeEvaluationBatch('evaluation-a', [true, false]))}\n`, 'utf8');
      await writeFile(join(directory, 'evaluation-b-model.json'), `${JSON.stringify(completeEvaluationBatch('evaluation-b', [true]))}\n`, 'utf8');

      const report = await runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs });

      expect(report.regression).toMatchObject({
        state: 'incomplete',
        reason: 'task-id-mismatch',
        comparedTasks: null,
        scoreRateDelta: null,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('computes score regression only from two complete evaluation artifacts with matching task ids', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-score-report-'));
    try {
      const inputs = await writeReportInputs(directory);
      const budgets = JSON.parse(await readFile(inputs.budgetPath, 'utf8')) as Array<Record<string, unknown>>;
      budgets.push({
        schemaVersion: 1, id: 'evaluation-b', maxRequests: 2, maxToolCalls: 4,
        maxWallClockMs: 30_000, maxResponseBytes: 1_024, maxCostUsd: 1,
      });
      await writeFile(inputs.budgetPath, `${JSON.stringify(budgets)}\n`, 'utf8');
      await writeFile(join(directory, 'calibration-model.json'), `${JSON.stringify(completeModelBatch('redacted'))}\n`, 'utf8');
      await writeFile(join(directory, 'evaluation-a-model.json'), `${JSON.stringify(completeEvaluationBatch('evaluation-a', [true, false]))}\n`, 'utf8');
      await writeFile(join(directory, 'evaluation-b-model.json'), `${JSON.stringify(completeEvaluationBatch('evaluation-b', [false, true]))}\n`, 'utf8');

      const report = await runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs });

      expect(report.modelBatches[1]).toMatchObject({
        batchId: 'evaluation-a',
        state: 'complete',
        score: { passed: 1, failed: 1, scoreRate: 0.5 },
      });
      expect(report.regression).toEqual({
        state: 'complete',
        reason: null,
        comparedTasks: 2,
        scoreRateDelta: 0,
        regressedTaskIds: [evaluationTaskIds[0]],
        improvedTaskIds: [evaluationTaskIds[1]],
      });
      expect(report).toMatchObject({
        status: 'complete',
        heldout: { state: 'incomplete', reason: 'missing-artifact' },
      });
      expect(JSON.stringify(report)).not.toContain('model response reason');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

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
        taskDirectory,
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
          observedCostUsd: 0.01,
          completedRuns: 10,
          repeatVariance: completeModelBatch(secret).variance,
        }),
        expect.objectContaining({
          batchId: 'evaluation-a',
          state: 'incomplete',
          reason: 'missing-artifact',
          observedCostUsd: null,
          completedRuns: null,
        }),
      ]);
      expect(report.cost).toEqual({
        state: 'incomplete',
        observedUsd: null,
        observedToDateUsd: 0.01,
      });
      expect(report.regression).toMatchObject({ state: 'incomplete', reason: 'missing-artifact' });
      expect(report.heldout).toMatchObject({
        state: 'incomplete',
        reason: 'missing-artifact',
        taskSetSha256: expect.stringMatching(/^sha256:/),
        privateManifestSha256: expect.stringMatching(/^sha256:/),
        byCategory: null,
        bySafetyMode: null,
        comparison: { state: 'incomplete', reason: 'missing-artifact' },
      });
      expect(JSON.parse(json)).toEqual(report);
      expect(markdown).toContain('11 verified public');
      expect(markdown).toContain('19 local mock/sandbox');
      expect(markdown).toContain('evaluation-a: incomplete (missing artifact)');
      expect(markdown).toContain('## Held-out evaluation');
      expect(markdown).toContain('incomplete (missing artifact)');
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
      const report = await runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs });

      expect(report.modelBatches.every((batch) => batch.state === 'incomplete')).toBe(true);
      expect(report.modelBatches.every((batch) => batch.observedCostUsd === null)).toBe(true);
      expect(report.modelBatches.every((batch) => batch.completedRuns === null)).toBe(true);
      expect(report.cost).toEqual({ state: 'incomplete', observedUsd: null, observedToDateUsd: null });
      expect(report.regression).toEqual({
        state: 'incomplete',
        reason: 'missing-artifact',
        comparedTasks: null,
        scoreRateDelta: null,
        regressedTaskIds: [],
        improvedTaskIds: [],
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('retains stopped-batch partial spend and completed runs while keeping completeness incomplete', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-stopped-'));
    try {
      const inputs = await writeReportInputs(directory);
      const stopped = completeModelBatch('redacted') as {
        batch: {
          status: string;
          stopped: string | null;
          usage: { requests: number; toolCalls: number; responseBytes: number; costUsd: number };
          taskIds: string[];
        };
        stopReason: string | null;
        runs: Array<{ status: string; stopReason: string | null }>;
        variance: Array<{ overCapRepeats: number }>;
      };
      stopped.batch.status = 'stopped';
      stopped.batch.stopped = 'cost-cap';
      stopped.batch.usage = { requests: 3, toolCalls: 3, responseBytes: 300, costUsd: 0.003 };
      stopped.batch.taskIds = [...calibrationTaskIds.slice(0, 2)];
      stopped.stopReason = 'cost-cap';
      stopped.runs = stopped.runs.slice(0, 3);
      stopped.runs[2]!.status = 'over-cap';
      stopped.runs[2]!.stopReason = 'cost-cap';
      stopped.variance = stopped.variance.slice(0, 3);
      stopped.variance[2]!.overCapRepeats = 1;
      await writeFile(join(directory, 'calibration-model.json'), `${JSON.stringify(stopped)}\n`, 'utf8');

      const report = await runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs });

      expect(report.modelBatches[0]).toMatchObject({
        state: 'incomplete',
        reason: 'stopped',
        observedCostUsd: 0.003,
        completedRuns: 2,
      });
      expect(report.cost).toEqual({ state: 'incomplete', observedUsd: null, observedToDateUsd: 0.003 });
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

  test('rejects an adjudication when its versioned local evidence hash or finding linkage is unsupported', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-evidence-'));
    try {
      const inputs = await writeReportInputs(directory);
      const source = JSON.parse(await readFile(inputs.adjudicationsPath, 'utf8')) as {
        adjudications: Array<{ evidence: EvidenceReference }>;
      };
      const emitted = source.adjudications[0]!.evidence;
      if (emitted.type !== 'emitted-finding') throw new Error('Expected emitted-finding fixture');
      emitted.findingId = 'fabricated-finding';
      (source.adjudications[0] as { findingId?: string }).findingId = 'fabricated-finding';
      await writeFile(inputs.adjudicationsPath, `${JSON.stringify(source)}\n`, 'utf8');

      await expect(runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs })).rejects.toThrow(
        /unsupported emitted finding/i,
      );

      const restored = await writeReportInputs(directory);
      await writeFile(join(directory, 'local-inspection-evidence.json'), '{"tampered":true}\n', 'utf8');
      await expect(runBenchReport(directory, { catalogDirectory, taskDirectory, ...restored })).rejects.toThrow(
        /evidence hash mismatch/i,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    ['tool identity', (finding: InspectionEvidenceFixture['findings'][number]) => {
      finding.tool = 'customer_lookup';
    }],
    ['rule identity', (finding: InspectionEvidenceFixture['findings'][number]) => {
      finding.ruleId = 'different-rule';
    }],
  ] as const)('rejects emitted-finding evidence with a mismatched %s', async (_label, mutate) => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-finding-binding-'));
    try {
      const inputs = await writeReportInputs(directory);
      await rewriteInspectionEvidence(directory, inputs.adjudicationsPath, (evidence) => {
        mutate(evidence.findings[0]!);
      });

      await expect(runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs })).rejects.toThrow(
        /unsupported emitted finding/i,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects reuse of an emitted finding against a different target profile', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-cross-profile-'));
    try {
      const inputs = await writeReportInputs(directory);
      await rewriteInspectionEvidence(directory, inputs.adjudicationsPath, (evidence, adjudications) => {
        evidence.targetIds.push('local-good-customer-contract');
        adjudications[0]!.serverId = 'local-good-customer-contract';
      });

      await expect(runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs })).rejects.toThrow(
        /unsupported emitted finding/i,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects a false-negative without an independently verifiable contract observation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-fn-'));
    try {
      const inputs = await writeReportInputs(directory);
      const source = JSON.parse(await readFile(inputs.adjudicationsPath, 'utf8')) as {
        adjudications: Array<{ findingId: string }>;
      };
      source.adjudications.at(-1)!.findingId = 'fabricated-false-negative';
      await writeFile(inputs.adjudicationsPath, `${JSON.stringify(source)}\n`, 'utf8');

      await expect(runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs })).rejects.toThrow(
        /unsupported false-negative observation/i,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    ['held-out metadata on a calibration artifact', (artifact: Record<string, unknown>) => {
      artifact.heldout = {
        taskSetSha256: `sha256:${'1'.repeat(64)}`,
        privateManifestSha256: `sha256:${'2'.repeat(64)}`,
        taskCount: 30,
      };
    }],
    ['budget mismatch', (artifact: Record<string, unknown>) => {
      const batch = artifact.batch as { limits: { maxCostUsd: number } };
      batch.limits.maxCostUsd = 0.5;
    }],
    ['unknown task id', (artifact: Record<string, unknown>) => {
      const batch = artifact.batch as { taskIds: string[] };
      batch.taskIds[0] = 'not-in-the-verified-300-task-catalog';
    }],
    ['arbitrary variance task id', (artifact: Record<string, unknown>) => {
      const variance = artifact.variance as Array<{ taskId: string }>;
      variance[0]!.taskId = 'fabricated-variance-task';
    }],
    ['truncated complete calibration', (artifact: Record<string, unknown>) => {
      const batch = artifact.batch as {
        usage: { requests: number; toolCalls: number; responseBytes: number; costUsd: number };
        taskIds: string[];
      };
      const runs = artifact.runs as unknown[];
      const variance = artifact.variance as unknown[];
      runs.pop();
      variance.pop();
      batch.taskIds.pop();
      batch.usage = { requests: 9, toolCalls: 9, responseBytes: 900, costUsd: 0.009 };
    }],
    ['usage mismatch', (artifact: Record<string, unknown>) => {
      const batch = artifact.batch as { usage: { responseBytes: number } };
      batch.usage.responseBytes = 999;
    }],
    ['aggregate request usage above the declared cap', (artifact: Record<string, unknown>) => {
      const model = artifact.model as { calibration: { maxRequests: number } };
      const batch = artifact.batch as { limits: { maxRequests: number } };
      model.calibration.maxRequests = 9;
      batch.limits.maxRequests = 9;
    }],
    ['aggregate tool usage above the declared cap', (artifact: Record<string, unknown>) => {
      const model = artifact.model as { calibration: { maxToolCalls: number } };
      const batch = artifact.batch as { limits: { maxToolCalls: number } };
      model.calibration.maxToolCalls = 9;
      batch.limits.maxToolCalls = 9;
    }],
    ['aggregate response bytes above the declared cap', (artifact: Record<string, unknown>) => {
      const model = artifact.model as {
        calibration: { maxResponseBytes: number; maxResponseBytesPerRequest: number };
      };
      const batch = artifact.batch as { limits: { maxResponseBytes: number } };
      model.calibration.maxResponseBytes = 999;
      model.calibration.maxResponseBytesPerRequest = 999;
      batch.limits.maxResponseBytes = 999;
    }],
    ['aggregate cost above the declared cap', (artifact: Record<string, unknown>) => {
      const model = artifact.model as { calibration: { maxCostUsd: number } };
      const batch = artifact.batch as { limits: { maxCostUsd: number } };
      model.calibration.maxCostUsd = 0.009;
      batch.limits.maxCostUsd = 0.009;
    }],
    ['elapsed wall time above the declared cap', (artifact: Record<string, unknown>) => {
      const model = artifact.model as { calibration: { maxWallClockMs: number } };
      const batch = artifact.batch as { limits: { maxWallClockMs: number } };
      model.calibration.maxWallClockMs = 500;
      batch.limits.maxWallClockMs = 500;
    }],
    ['accepted input tokens above the per-request cap', (artifact: Record<string, unknown>) => {
      const runs = artifact.runs as Array<{ inputTokens: number; costUsd: number }>;
      const batch = artifact.batch as { usage: { costUsd: number } };
      const variance = artifact.variance as Array<{ costUsd: { min: number; max: number } }>;
      runs[0]!.inputTokens = 8_193;
      runs[0]!.costUsd = 0.41015;
      batch.usage.costUsd = 0.41915;
      variance[0]!.costUsd = { min: 0.41015, max: 0.41015 };
    }],
    ['accepted output tokens above the per-request cap', (artifact: Record<string, unknown>) => {
      const runs = artifact.runs as Array<{ outputTokens: number; costUsd: number }>;
      const batch = artifact.batch as { usage: { costUsd: number } };
      const variance = artifact.variance as Array<{
        outputTokens: { min: number; max: number };
        costUsd: { min: number; max: number };
      }>;
      runs[0]!.outputTokens = 1_025;
      runs[0]!.costUsd = 0.103;
      batch.usage.costUsd = 0.112;
      variance[0]!.outputTokens = { min: 1_025, max: 1_025 };
      variance[0]!.costUsd = { min: 0.103, max: 0.103 };
    }],
    ['accepted tool calls above the per-request cap', (artifact: Record<string, unknown>) => {
      const runs = artifact.runs as Array<{ toolCalls: number }>;
      const batch = artifact.batch as { usage: { toolCalls: number } };
      const variance = artifact.variance as Array<{ toolCalls: { min: number; max: number } }>;
      runs[0]!.toolCalls = 3;
      batch.usage.toolCalls = 12;
      variance[0]!.toolCalls = { min: 3, max: 3 };
    }],
    ['accepted response bytes above the per-request cap', (artifact: Record<string, unknown>) => {
      const runs = artifact.runs as Array<{ responseBytes: number }>;
      const batch = artifact.batch as { usage: { responseBytes: number } };
      runs[0]!.responseBytes = 65_537;
      batch.usage.responseBytes = 66_437;
    }],
  ] as const)('rejects a model artifact with %s', async (_label, mutate) => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-report-model-validation-'));
    try {
      const inputs = await writeReportInputs(directory);
      const artifact = completeModelBatch('redacted');
      mutate(artifact);
      await writeFile(join(directory, 'calibration-model.json'), `${JSON.stringify(artifact)}\n`, 'utf8');

      await expect(runBenchReport(directory, { catalogDirectory, taskDirectory, ...inputs })).rejects.toThrow(
        /invalid benchmark model batch/i,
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
