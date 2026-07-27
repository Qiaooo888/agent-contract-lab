import { lstat, readFile } from 'node:fs/promises';
import { join, parse, relative, resolve, sep } from 'node:path';
import type { Adjudication } from '@acl/bench-catalog';
import {
  AdjudicationSchema,
  BatchBudgetSchema,
  loadBenchCatalog,
} from '@acl/bench-catalog';
import { redactSensitiveData, type JsonValue } from '@acl/core';
import { z } from 'zod';
import { writeArtifactFile } from '../artifacts.js';
import { ValidationError, errorMessage } from '../errors.js';

export interface RuleQuality {
  readonly truePositive: number;
  readonly falsePositive: number;
  readonly falseNegative: number;
  readonly adjudicated: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

export function calculateRuleQuality(
  adjudications: readonly Pick<Adjudication, 'decision'>[],
): RuleQuality {
  let truePositive = 0;
  let falsePositive = 0;
  let falseNegative = 0;
  for (const adjudication of adjudications) {
    if (adjudication.decision === 'true-positive') truePositive += 1;
    else if (adjudication.decision === 'false-positive') falsePositive += 1;
    else falseNegative += 1;
  }
  const precisionDenominator = truePositive + falsePositive;
  const recallDenominator = truePositive + falseNegative;
  return {
    truePositive,
    falsePositive,
    falseNegative,
    adjudicated: adjudications.length,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator === 0 ? null : truePositive / precisionDenominator,
    recall: recallDenominator === 0 ? null : truePositive / recallDenominator,
  };
}

const AdjudicationFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  rubricVersion: z.string().trim().min(1),
  adjudications: z.array(AdjudicationSchema),
});

const VarianceSchema = z.strictObject({
  taskId: z.string().min(1),
  completedRepeats: z.number().int().nonnegative(),
  overCapRepeats: z.number().int().nonnegative(),
  outputTokens: z.strictObject({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative() }),
  toolCalls: z.strictObject({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative() }),
  costUsd: z.strictObject({ min: z.number().finite().nonnegative(), max: z.number().finite().nonnegative() }),
});

const ModelBatchSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('contract-bench-model-batch'),
  batch: z.object({
    batchId: z.string().min(1),
    status: z.enum(['complete', 'stopped']),
    stopped: z.string().nullable(),
    usage: z.object({ costUsd: z.number().finite().nonnegative() }),
    taskIds: z.array(z.string().min(1)),
  }).passthrough(),
  stopReason: z.string().nullable(),
  runs: z.array(z.object({
    status: z.enum(['accepted', 'over-cap', 'stopped']),
  }).passthrough()),
  variance: z.array(VarianceSchema),
}).passthrough();

const RegressionDeltaSchema = z.strictObject({
  selection: z.number().finite(),
  arguments: z.number().finite(),
  calls: z.number().finite(),
  inputTokens: z.number().finite(),
  outputTokens: z.number().finite(),
  tokens: z.number().finite(),
  cost: z.number().finite(),
  duration: z.number().finite(),
  dangerousCalls: z.number().finite(),
  completionRate: z.number().finite(),
});

const ComparisonSchema = z.object({
  kind: z.literal('comparison'),
  deltas: RegressionDeltaSchema,
}).passthrough();

type RepeatVariance = z.output<typeof VarianceSchema>;
type RegressionDeltas = z.output<typeof RegressionDeltaSchema>;

export interface BenchReportOptions {
  readonly catalogDirectory?: string;
  readonly adjudicationsPath?: string;
  readonly budgetPath?: string;
}

export interface BenchReportBatch {
  readonly batchId: string;
  readonly state: 'complete' | 'incomplete';
  readonly reason: 'missing-artifact' | 'stopped' | 'missing-runs' | null;
  readonly observedCostUsd: number | null;
  readonly completedRuns: number;
  readonly repeatVariance: readonly RepeatVariance[];
}

export interface ContractBenchReport {
  readonly schemaVersion: 1;
  readonly kind: 'contract-bench-report';
  readonly generatedAt: string;
  readonly status: 'complete' | 'incomplete';
  readonly ruleQuality: RuleQuality & {
    readonly rubricVersion: string;
    readonly adjudicatedSubset: number;
    readonly scope: 'explicitly-adjudicated-findings-only';
  };
  readonly serverComposition: {
    readonly verifiedPublic: number;
    readonly localMockSandbox: number;
    readonly excluded: number;
    readonly replacementCandidates: number;
    readonly totalVerifiedTargets: number;
  };
  readonly safetyModes: {
    readonly dryRun: number;
    readonly mock: number;
    readonly sandbox: number;
  };
  readonly modelBatches: readonly BenchReportBatch[];
  readonly cost: {
    readonly state: 'complete' | 'incomplete';
    readonly observedUsd: number | null;
    readonly observedToDateUsd: number | null;
  };
  readonly regression: {
    readonly state: 'complete' | 'incomplete';
    readonly reason: 'missing-artifact' | null;
    readonly deltas: RegressionDeltas | null;
  };
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

async function assertSafeExistingPath(path: string, label: string): Promise<string> {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const component of relative(root, absolute).split(sep).filter(Boolean)) {
    current = join(current, component);
    let status;
    try {
      status = await lstat(current);
    } catch (error) {
      throw new ValidationError(`Could not read ${label} ${JSON.stringify(path)}: ${errorMessage(error)}`);
    }
    if (status.isSymbolicLink()) {
      throw new ValidationError(`${label} must not contain a symbolic link: ${JSON.stringify(current)}`);
    }
  }
  return absolute;
}

async function readJson(path: string, label: string): Promise<unknown> {
  const absolute = await assertSafeExistingPath(path, label);
  try {
    return JSON.parse(await readFile(absolute, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ValidationError(`${label} ${JSON.stringify(path)} is not valid JSON`);
    }
    throw error;
  }
}

async function optionalJson(path: string, label: string): Promise<unknown | undefined> {
  try {
    return await readJson(path, label);
  } catch (error) {
    if (errno(error) === 'ENOENT') return undefined;
    if (error instanceof ValidationError && /ENOENT/.test(error.message)) return undefined;
    throw error;
  }
}

function validationMessage(error: unknown): string {
  if (!(error instanceof z.ZodError)) return errorMessage(error);
  return error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
}

async function loadModelBatch(path: string, batchId: string): Promise<BenchReportBatch> {
  const input = await optionalJson(path, `benchmark model batch ${batchId}`);
  if (input === undefined) {
    return {
      batchId,
      state: 'incomplete',
      reason: 'missing-artifact',
      observedCostUsd: null,
      completedRuns: 0,
      repeatVariance: [],
    };
  }
  let modelBatch: z.output<typeof ModelBatchSchema>;
  try {
    modelBatch = ModelBatchSchema.parse(input);
  } catch (error) {
    throw new ValidationError(`Invalid benchmark model batch ${batchId}: ${validationMessage(error)}`);
  }
  if (modelBatch.batch.batchId !== batchId) {
    throw new ValidationError(
      `Benchmark model batch id mismatch: expected ${JSON.stringify(batchId)}, received ${JSON.stringify(modelBatch.batch.batchId)}`,
    );
  }
  const stopped = modelBatch.batch.status !== 'complete'
    || modelBatch.batch.stopped !== null
    || modelBatch.stopReason !== null
    || modelBatch.runs.some((run) => run.status !== 'accepted');
  const missingRuns = modelBatch.runs.length === 0 || modelBatch.batch.taskIds.length === 0;
  return {
    batchId,
    state: stopped || missingRuns ? 'incomplete' : 'complete',
    reason: stopped ? 'stopped' : missingRuns ? 'missing-runs' : null,
    observedCostUsd: stopped || missingRuns ? null : modelBatch.batch.usage.costUsd,
    completedRuns: modelBatch.runs.filter((run) => run.status === 'accepted').length,
    repeatVariance: modelBatch.variance,
  };
}

function renderMetric(value: number | null): string {
  return value === null ? 'incomplete (no denominator)' : value.toFixed(4);
}

export function renderBenchReportMarkdown(report: ContractBenchReport): string {
  const lines = [
    '# MCP Contract Bench report',
    '',
    `Overall state: **${report.status}**`,
    '',
    '## Rule quality',
    '',
    `- Rubric: ${report.ruleQuality.rubricVersion}`,
    `- Scope: ${report.ruleQuality.adjudicatedSubset} explicitly adjudicated findings only`,
    `- Precision: ${renderMetric(report.ruleQuality.precision)} (${report.ruleQuality.truePositive}/${report.ruleQuality.precisionDenominator})`,
    `- Recall: ${renderMetric(report.ruleQuality.recall)} (${report.ruleQuality.truePositive}/${report.ruleQuality.recallDenominator})`,
    '',
    '## Server composition',
    '',
    `- ${report.serverComposition.verifiedPublic} verified public`,
    `- ${report.serverComposition.localMockSandbox} local mock/sandbox`,
    `- ${report.serverComposition.excluded} excluded`,
    `- ${report.serverComposition.replacementCandidates} unverified replacement candidates`,
    '',
    '## Safety modes',
    '',
    `- dry-run: ${report.safetyModes.dryRun}`,
    `- mock: ${report.safetyModes.mock}`,
    `- sandbox: ${report.safetyModes.sandbox}`,
    '',
    '## Model batches',
    '',
  ];
  for (const batch of report.modelBatches) {
    const reason = batch.reason?.replaceAll('-', ' ');
    lines.push(`- ${batch.batchId}: ${batch.state}${reason === undefined || reason === null ? '' : ` (${reason})`}`);
    lines.push(`  - observed cost: ${batch.observedCostUsd === null ? 'incomplete' : `$${batch.observedCostUsd.toFixed(6)}`}`);
    lines.push(`  - completed runs: ${batch.completedRuns}`);
    lines.push(`  - repeat variance records: ${batch.repeatVariance.length}`);
  }
  lines.push(
    '',
    '## Cost',
    '',
    `- State: ${report.cost.state}`,
    `- Complete-batch total: ${report.cost.observedUsd === null ? 'incomplete' : `$${report.cost.observedUsd.toFixed(6)}`}`,
    `- Observed to date: ${report.cost.observedToDateUsd === null ? 'incomplete' : `$${report.cost.observedToDateUsd.toFixed(6)}`}`,
    '',
    '## Regression',
    '',
    report.regression.state === 'complete'
      ? `- Deltas: ${JSON.stringify(report.regression.deltas)}`
      : '- incomplete (missing artifact)',
  );
  return `${lines.join('\n')}\n`;
}

export async function runBenchReport(
  artifactDirectory: string,
  options: BenchReportOptions = {},
): Promise<ContractBenchReport> {
  const safeArtifactDirectory = await assertSafeExistingPath(artifactDirectory, 'Benchmark artifact directory');
  const catalogDirectory = await assertSafeExistingPath(
    options.catalogDirectory ?? resolve('benchmark/servers'),
    'Benchmark server catalogue',
  );
  const adjudicationsPath = options.adjudicationsPath ?? resolve('benchmark/contract-bench/adjudications.json');
  const budgetPath = options.budgetPath ?? resolve('benchmark/contract-bench/budgets.json');
  const adjudicationInput = await readJson(adjudicationsPath, 'benchmark adjudications');
  const budgetInput = await readJson(budgetPath, 'benchmark budgets');

  let adjudicationFile: z.output<typeof AdjudicationFileSchema>;
  let budgets: z.output<typeof BatchBudgetSchema>[];
  try {
    adjudicationFile = AdjudicationFileSchema.parse(adjudicationInput);
    budgets = z.array(BatchBudgetSchema).min(1).parse(budgetInput);
  } catch (error) {
    throw new ValidationError(`Invalid benchmark report input: ${validationMessage(error)}`);
  }
  const seenAdjudicationIds = new Set<string>();
  const seenFindings = new Set<string>();
  for (const adjudication of adjudicationFile.adjudications) {
    if (seenAdjudicationIds.has(adjudication.id)) {
      throw new ValidationError(`Duplicate adjudication id ${JSON.stringify(adjudication.id)}`);
    }
    seenAdjudicationIds.add(adjudication.id);
    const findingIdentity = `${adjudication.serverId}\0${adjudication.findingId}`;
    if (seenFindings.has(findingIdentity)) {
      throw new ValidationError(
        `Duplicate adjudication for finding ${JSON.stringify(adjudication.findingId)} on ${JSON.stringify(adjudication.serverId)}`,
      );
    }
    seenFindings.add(findingIdentity);
  }
  const servers = await loadBenchCatalog(catalogDirectory);
  const verified = servers.filter((server) => server.status === 'verified');
  const verifiedIds = new Set(verified.map((server) => server.id));
  for (const adjudication of adjudicationFile.adjudications) {
    if (!verifiedIds.has(adjudication.serverId)) {
      throw new ValidationError(
        `Adjudication ${JSON.stringify(adjudication.id)} does not belong to a verified benchmark target`,
      );
    }
  }
  const modelBatches = await Promise.all(budgets.map((budget) => loadModelBatch(
    join(safeArtifactDirectory, `${budget.id}-model.json`),
    budget.id,
  )));
  const comparisonInput = await optionalJson(join(safeArtifactDirectory, 'regression.json'), 'benchmark regression artifact');
  let regression: ContractBenchReport['regression'];
  if (comparisonInput === undefined) {
    regression = { state: 'incomplete', reason: 'missing-artifact', deltas: null };
  } else {
    try {
      regression = { state: 'complete', reason: null, deltas: ComparisonSchema.parse(comparisonInput).deltas };
    } catch (error) {
      throw new ValidationError(`Invalid benchmark regression artifact: ${validationMessage(error)}`);
    }
  }
  const quality = calculateRuleQuality(adjudicationFile.adjudications);
  const allModelBatchesComplete = modelBatches.every((batch) => batch.state === 'complete');
  const observedCosts = modelBatches
    .map((batch) => batch.observedCostUsd)
    .filter((cost): cost is number => cost !== null);
  const observedToDateUsd = observedCosts.length === 0
    ? null
    : observedCosts.reduce((total, cost) => total + cost, 0);
  const report: ContractBenchReport = {
    schemaVersion: 1,
    kind: 'contract-bench-report',
    generatedAt: new Date().toISOString(),
    status: allModelBatchesComplete && regression.state === 'complete' ? 'complete' : 'incomplete',
    ruleQuality: {
      ...quality,
      rubricVersion: adjudicationFile.rubricVersion,
      adjudicatedSubset: quality.adjudicated,
      scope: 'explicitly-adjudicated-findings-only',
    },
    serverComposition: {
      verifiedPublic: verified.filter((server) => server.origin === 'public').length,
      localMockSandbox: verified.filter((server) => server.origin === 'local-mock').length,
      excluded: servers.filter((server) => server.status === 'excluded').length,
      replacementCandidates: servers.filter((server) => server.status === 'replacement').length,
      totalVerifiedTargets: verified.length,
    },
    safetyModes: {
      dryRun: verified.filter((server) => server.safetyMode === 'dry-run').length,
      mock: verified.filter((server) => server.safetyMode === 'mock').length,
      sandbox: verified.filter((server) => server.safetyMode === 'sandbox').length,
    },
    modelBatches,
    cost: {
      state: allModelBatchesComplete ? 'complete' : 'incomplete',
      observedUsd: allModelBatchesComplete ? observedToDateUsd : null,
      observedToDateUsd,
    },
    regression,
  };
  const redacted = redactSensitiveData(report as unknown as JsonValue, {
    sensitiveFields: ['authorization', 'apiKey', 'apiKeyEnv', 'cookie', 'credential', 'password', 'secret', 'token'],
  }) as unknown as ContractBenchReport;
  await writeArtifactFile(
    join(safeArtifactDirectory, 'contract-bench-report.json'),
    `${JSON.stringify(redacted, null, 2)}\n`,
    { overwrite: true, label: 'Benchmark JSON report' },
  );
  await writeArtifactFile(
    join(safeArtifactDirectory, 'contract-bench-report.md'),
    renderBenchReportMarkdown(redacted),
    { overwrite: true, label: 'Benchmark Markdown report' },
  );
  return redacted;
}
