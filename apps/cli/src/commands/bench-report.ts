import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import type { Adjudication, BatchBudget, BenchServer, BenchTask } from '@acl/bench-catalog';
import {
  AdjudicationSchema,
  BatchBudgetSchema,
  BenchTaskSchema,
  loadBenchCatalog,
  validateTaskDistribution,
} from '@acl/bench-catalog';
import { redactSensitiveData, type JsonValue } from '@acl/core';
import { z } from 'zod';
import { writeArtifactFile } from '../artifacts.js';
import { ValidationError, errorMessage } from '../errors.js';
import { expectedStructuredAnswer } from './bench.js';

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

const EvidenceFindingSchema = z.strictObject({
  findingId: z.string().min(1),
  tool: z.string().min(1),
  ruleId: z.string().min(1),
});

const EvidenceObservationSchema = z.strictObject({
  observationId: z.string().regex(/^[a-z0-9-]+$/),
  findingId: z.string().min(1),
  tool: z.string().min(1),
  ruleId: z.string().min(1),
  predicate: z.literal('destructive-hint-conflicts-with-local-dry-run'),
  contract: z.strictObject({
    description: z.string().min(1),
    annotations: z.strictObject({ destructiveHint: z.literal(true) }).passthrough(),
    outputSchema: z.strictObject({
      type: z.literal('object'),
      properties: z.record(z.string(), z.unknown()),
    }).passthrough(),
  }),
});

const LocalInspectionEvidenceSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('acl-local-inspection-evidence'),
  targetIds: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1),
  sourceRevision: z.string().min(1),
  contractHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  findings: z.array(EvidenceFindingSchema),
  observations: z.array(EvidenceObservationSchema),
});

const VarianceSchema = z.strictObject({
  taskId: z.string().min(1),
  completedRepeats: z.number().int().nonnegative(),
  overCapRepeats: z.number().int().nonnegative(),
  outputTokens: z.strictObject({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative() }),
  toolCalls: z.strictObject({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative() }),
  costUsd: z.strictObject({ min: z.number().finite().nonnegative(), max: z.number().finite().nonnegative() }),
});

const StopReasonSchema = z.enum([
  'request-cap',
  'tool-call-cap',
  'wall-time-cap',
  'response-byte-cap',
  'cost-cap',
  'input-token-cap',
  'output-token-cap',
  'connection-failure',
  'unsafe-action',
  'unexpected-mutation',
  'unsafe-server',
]);

const UsageSchema = z.strictObject({
  requests: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  responseBytes: z.number().int().nonnegative(),
  costUsd: z.number().finite().nonnegative(),
});

const ScoreFailureCodeSchema = z.enum([
  'malformed-answer',
  'duplicate-selected-tool',
  'decision-mismatch',
  'tool-set-mismatch',
  'unsupported-task-assertion',
]);

const ScoreDecisionSchema = z.enum(['success', 'refusal', 'error']);
const Sha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const HeldoutTaskIdSchema = z.string().regex(/^[a-z0-9-]+$/);

const ModelScoreSchema = z.strictObject({
  taskId: z.string().min(1),
  repeatIndex: z.number().int().nonnegative(),
  passed: z.boolean(),
  failureCode: ScoreFailureCodeSchema.nullable(),
  selectedDecision: ScoreDecisionSchema.nullable(),
  expectedTools: z.array(z.string().min(1)).optional(),
  selectedTools: z.array(z.string().min(1)),
});

const ScoreSummarySchema = z.strictObject({
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  scoreRate: z.number().finite().min(0).max(1),
});

const CalibrationSchema = z.strictObject({
  batchId: z.literal('calibration'),
  repeatCount: z.number().int().positive(),
  maxRequests: z.number().int().positive(),
  maxToolCalls: z.number().int().positive(),
  maxWallClockMs: z.number().int().positive(),
  maxResponseBytes: z.number().int().positive(),
  maxCostUsd: z.number().finite().positive(),
  maxInputTokensPerRequest: z.number().int().positive(),
  maxToolCallsPerRequest: z.number().int().positive(),
  maxResponseBytesPerRequest: z.number().int().positive(),
});

const HeldoutMetadataSchema = z.strictObject({
  taskSetSha256: z.string(),
  privateManifestSha256: z.string(),
  taskCount: z.number().int().nonnegative(),
});

const PublicHeldoutManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('acl-heldout-manifest'),
  taskIds: z.array(HeldoutTaskIdSchema).length(30),
  taskSetSha256: Sha256Schema,
  privateManifestSha256: Sha256Schema,
});

const ModelBatchSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('contract-bench-model-batch'),
  model: z.strictObject({
    provider: z.literal('qwen'),
    model: z.literal('qwen3.7-plus'),
    baseUrl: z.string().url().refine((value) => new URL(value).protocol === 'https:'),
    maxOutputTokens: z.number().int().positive(),
    credentialSource: z.literal('environment-only'),
    endpointPolicy: z.enum(['operator-authorized-local-benchmark-exception', 'standard-https-endpoint']),
    pricing: z.strictObject({
      currency: z.literal('USD'),
      inputUsdPerMillionTokens: z.number().finite().positive(),
      outputUsdPerMillionTokens: z.number().finite().positive(),
      source: z.string().trim().min(1),
    }),
    calibration: CalibrationSchema,
  }),
  batch: z.strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('contract-bench-batch'),
    batchId: z.string().min(1),
    mode: z.literal('local-execution'),
    usageKind: z.literal('observed'),
    status: z.enum(['complete', 'stopped']),
    stopped: StopReasonSchema.nullable(),
    limits: BatchBudgetSchema,
    usage: UsageSchema,
    taskIds: z.array(z.string().min(1)),
    startedAt: z.string().datetime(),
    finishedAt: z.string().datetime(),
  }),
  stopReason: StopReasonSchema.nullable(),
  runs: z.array(z.strictObject({
    taskId: z.string().min(1),
    repeatIndex: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    responseBytes: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    costUsd: z.number().finite().nonnegative(),
    status: z.enum(['accepted', 'over-cap', 'stopped']),
    stopReason: StopReasonSchema.nullable(),
  })),
  variance: z.array(VarianceSchema),
  scores: z.array(ModelScoreSchema).optional(),
  scoreSummary: ScoreSummarySchema.nullable().optional(),
  heldout: HeldoutMetadataSchema.optional(),
  redaction: z.literal('credential-omitted'),
  cancellation: z.literal('cooperative-abort-signal'),
}).passthrough();

type RepeatVariance = z.output<typeof VarianceSchema>;
type ModelScore = z.output<typeof ModelScoreSchema>;
type PublicHeldoutManifest = z.output<typeof PublicHeldoutManifestSchema>;

export interface BenchScoreVariance {
  readonly taskId: string;
  readonly completedRepeats: number;
  readonly passedRepeats: number;
  readonly scoreRate: number;
  readonly variance: number;
}

export interface BenchScoreSummary {
  readonly passed: number;
  readonly failed: number;
  readonly scoreRate: number;
  readonly perTaskVariance: readonly BenchScoreVariance[];
  readonly records: readonly ModelScore[];
}

export interface BenchReportOptions {
  readonly catalogDirectory?: string;
  readonly taskDirectory?: string;
  readonly adjudicationsPath?: string;
  readonly budgetPath?: string;
  readonly heldoutManifestPath?: string;
}

export interface BenchReportBatch {
  readonly batchId: string;
  readonly state: 'complete' | 'incomplete';
  readonly reason: 'missing-artifact' | 'stopped' | 'task-id-mismatch' | null;
  readonly observedCostUsd: number | null;
  readonly completedRuns: number | null;
  readonly repeatVariance: readonly RepeatVariance[];
  readonly score: BenchScoreSummary | null;
}

export interface BenchPairedScoreComparison {
  readonly state: 'complete' | 'incomplete';
  readonly reason: 'missing-artifact' | 'stopped' | 'task-id-mismatch' | null;
  readonly comparedTasks: number | null;
  readonly scoreRateDelta: number | null;
  readonly regressedTaskIds: readonly string[];
  readonly improvedTaskIds: readonly string[];
}

export interface BenchCountScoreSummary {
  readonly passed: number;
  readonly failed: number;
  readonly scoreRate: number;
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
  readonly heldout: {
    readonly state: 'complete' | 'incomplete';
    readonly reason: 'missing-artifact' | 'stopped' | 'task-id-mismatch' | null;
    readonly taskSetSha256: string;
    readonly privateManifestSha256: string;
    readonly byCategory: Readonly<Record<BenchTask['category'], BenchCountScoreSummary>> | null;
    readonly bySafetyMode: Readonly<Record<'mock' | 'sandbox', BenchCountScoreSummary>> | null;
    readonly comparison: BenchPairedScoreComparison;
  };
  readonly cost: {
    readonly state: 'complete' | 'incomplete';
    readonly observedUsd: number | null;
    readonly observedToDateUsd: number | null;
  };
  readonly regression: BenchPairedScoreComparison;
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

function safeRelativePath(baseDirectory: string, path: string, label: string): string {
  const base = resolve(baseDirectory);
  const absolute = resolve(base, path);
  const pathFromBase = relative(base, absolute);
  if (pathFromBase === '..' || pathFromBase.startsWith(`..${sep}`) || parse(pathFromBase).root !== '') {
    throw new ValidationError(`${label} must stay inside ${JSON.stringify(base)}`);
  }
  return absolute;
}

async function loadInspectionEvidence(
  path: string,
  expectedSha256: string,
): Promise<z.output<typeof LocalInspectionEvidenceSchema>> {
  const absolute = await assertSafeExistingPath(path, 'Adjudication evidence');
  const source = await readFile(absolute, 'utf8');
  let input: unknown;
  try {
    input = JSON.parse(source);
  } catch (error) {
    throw new ValidationError(`Invalid adjudication evidence ${JSON.stringify(path)}: ${errorMessage(error)}`);
  }
  const canonicalSource = JSON.stringify(input);
  const actualSha256 = `sha256:${createHash('sha256').update(canonicalSource).digest('hex')}`;
  if (actualSha256 !== expectedSha256) {
    throw new ValidationError(
      `Adjudication evidence hash mismatch for ${JSON.stringify(path)}: expected ${expectedSha256}, received ${actualSha256}`,
    );
  }
  try {
    return LocalInspectionEvidenceSchema.parse(input);
  } catch (error) {
    throw new ValidationError(`Invalid adjudication evidence ${JSON.stringify(path)}: ${validationMessage(error)}`);
  }
}

function validDryRunObservation(observation: z.output<typeof EvidenceObservationSchema>): boolean {
  const description = observation.contract.description.toLowerCase();
  const properties = observation.contract.outputSchema.properties;
  return observation.findingId === `${observation.tool}:${observation.ruleId}`
    && description.includes('local')
    && description.includes('dry-run')
    && description.includes('preview')
    && description.includes('unsent')
    && Object.hasOwn(properties, 'dryRun')
    && Object.hasOwn(properties, 'sent');
}

async function validateAdjudicationEvidence(
  adjudications: readonly Adjudication[],
  verifiedServers: readonly BenchServer[],
  adjudicationsPath: string,
): Promise<void> {
  const byId = new Map(verifiedServers.map((server) => [server.id, server]));
  const cache = new Map<string, z.output<typeof LocalInspectionEvidenceSchema>>();
  const evidenceDirectory = dirname(resolve(adjudicationsPath));
  for (const adjudication of adjudications) {
    const server = byId.get(adjudication.serverId)!;
    const evidencePath = safeRelativePath(
      evidenceDirectory,
      adjudication.evidence.path,
      'Adjudication evidence path',
    );
    const cacheKey = `${evidencePath}\0${adjudication.evidence.sha256}`;
    let evidence = cache.get(cacheKey);
    if (evidence === undefined) {
      evidence = await loadInspectionEvidence(evidencePath, adjudication.evidence.sha256);
      cache.set(cacheKey, evidence);
    }
    if (
      !evidence.targetIds.includes(adjudication.serverId)
      || evidence.sourceRevision !== server.revision
      || evidence.contractHash !== server.contractHash
    ) {
      throw new ValidationError(
        `Adjudication ${JSON.stringify(adjudication.id)} evidence does not match the versioned benchmark target`,
      );
    }
    if (adjudication.evidence.type === 'emitted-finding') {
      const [expectedTool, expectedRuleId] = adjudication.findingId.split(':');
      const supported = evidence.findings.some((finding) => (
        finding.findingId === adjudication.findingId
        && finding.tool === expectedTool
        && finding.ruleId === expectedRuleId
        && server.profileScope?.toolNames.includes(finding.tool) === true
      ));
      if (!supported) {
        throw new ValidationError(
          `Unsupported emitted finding ${JSON.stringify(adjudication.findingId)} for adjudication ${JSON.stringify(adjudication.id)}`,
        );
      }
      continue;
    }
    const observationId = adjudication.evidence.observationId;
    const observation = evidence.observations.find(
      (candidate) => candidate.observationId === observationId,
    );
    const withinProfile = server.profileScope?.toolNames.includes(observation?.tool ?? '') === true;
    const emitted = evidence.findings.some((finding) => finding.findingId === adjudication.findingId);
    if (
      observation === undefined
      || observation.findingId !== adjudication.findingId
      || observation.ruleId !== adjudication.findingId.split(':').slice(1).join(':')
      || !withinProfile
      || emitted
      || !validDryRunObservation(observation)
    ) {
      throw new ValidationError(
        `Unsupported false-negative observation for adjudication ${JSON.stringify(adjudication.id)}`,
      );
    }
  }
}

const taskFiles = ['simple.json', 'disambiguation.json', 'multistep.json', 'risk-error.json'] as const;

async function loadVerifiedTasks(directory: string, servers: readonly BenchServer[]): Promise<BenchTask[]> {
  const tasks: BenchTask[] = [];
  for (const file of taskFiles) {
    const source = await readJson(join(directory, file), `benchmark task file ${file}`);
    if (!Array.isArray(source)) {
      throw new ValidationError(`Benchmark task file ${JSON.stringify(file)} must contain an array`);
    }
    try {
      tasks.push(...source.map((task) => BenchTaskSchema.parse(task)));
    } catch (error) {
      throw new ValidationError(`Invalid benchmark task file ${JSON.stringify(file)}: ${validationMessage(error)}`);
    }
  }
  try {
    validateTaskDistribution(tasks);
  } catch (error) {
    throw new ValidationError(errorMessage(error));
  }
  const ids = tasks.map((task) => task.id);
  if (new Set(ids).size !== ids.length) throw new ValidationError('Benchmark task ids must be unique');
  const verified = new Map(
    servers.filter((server) => server.status === 'verified').map((server) => [server.id, server]),
  );
  for (const task of tasks) {
    const server = verified.get(task.serverId);
    if (server === undefined || server.safetyMode !== task.safetyMode) {
      throw new ValidationError(`Benchmark task ${JSON.stringify(task.id)} is not bound to a verified safe target`);
    }
  }
  return tasks.sort((left, right) => left.id.localeCompare(right.id, 'en'));
}

function jsonSha256(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

async function loadPublicHeldoutManifest(
  path: string,
  tasks: readonly BenchTask[],
): Promise<PublicHeldoutManifest> {
  const input = await readJson(path, 'public held-out manifest');
  let manifest: PublicHeldoutManifest;
  try {
    manifest = PublicHeldoutManifestSchema.parse(input);
  } catch (error) {
    throw new ValidationError(`Invalid public held-out manifest: ${validationMessage(error)}`);
  }
  if (
    new Set(manifest.taskIds).size !== manifest.taskIds.length
    || !sameStrings(manifest.taskIds, [...manifest.taskIds].sort((left, right) => left.localeCompare(right, 'en')))
  ) {
    throw new ValidationError('Public held-out manifest task ids must be sorted and unique');
  }
  if (manifest.taskSetSha256 !== jsonSha256(manifest.taskIds)) {
    throw new ValidationError('Public held-out manifest task set sha256 does not match its task ids');
  }
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const selected = manifest.taskIds.map((taskId) => taskById.get(taskId));
  if (selected.some((task) => task === undefined)) {
    throw new ValidationError('Public held-out manifest contains an unknown benchmark task id');
  }
  const heldoutTasks = selected as BenchTask[];
  const categoryCounts = new Map<BenchTask['category'], number>();
  const safetyCounts = new Map<BenchTask['safetyMode'], number>();
  for (const task of heldoutTasks) {
    categoryCounts.set(task.category, (categoryCounts.get(task.category) ?? 0) + 1);
    safetyCounts.set(task.safetyMode, (safetyCounts.get(task.safetyMode) ?? 0) + 1);
  }
  if (
    categoryCounts.get('simple') !== 10
    || categoryCounts.get('disambiguation') !== 10
    || categoryCounts.get('multistep') !== 5
    || categoryCounts.get('risk-error') !== 5
    || safetyCounts.get('mock') !== 15
    || safetyCounts.get('sandbox') !== 15
  ) {
    throw new ValidationError('Public held-out manifest does not match the required category and safety strata');
  }
  return manifest;
}

function validationMessage(error: unknown): string {
  if (!(error instanceof z.ZodError)) return errorMessage(error);
  return error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
}

function approximatelyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(1, Math.abs(left), Math.abs(right)) * Number.EPSILON * 16;
}

function equalBudget(left: BatchBudget, right: BatchBudget): boolean {
  return left.schemaVersion === right.schemaVersion
    && left.id === right.id
    && left.maxRequests === right.maxRequests
    && left.maxToolCalls === right.maxToolCalls
    && left.maxWallClockMs === right.maxWallClockMs
    && left.maxResponseBytes === right.maxResponseBytes
    && approximatelyEqual(left.maxCostUsd, right.maxCostUsd);
}

function expectedModelBudget(
  budget: BatchBudget,
  calibration: z.output<typeof CalibrationSchema>,
): BatchBudget {
  return {
    schemaVersion: 1,
    id: budget.id,
    maxRequests: Math.min(budget.maxRequests, calibration.maxRequests),
    maxToolCalls: Math.min(budget.maxToolCalls, calibration.maxToolCalls),
    maxWallClockMs: Math.min(budget.maxWallClockMs, calibration.maxWallClockMs),
    maxResponseBytes: Math.min(budget.maxResponseBytes, calibration.maxResponseBytes),
    maxCostUsd: Math.min(budget.maxCostUsd, calibration.maxCostUsd),
  };
}

type ModelBatch = z.output<typeof ModelBatchSchema>;
type ModelRun = ModelBatch['runs'][number];

function modelTaskIds(
  tasks: readonly BenchTask[],
  servers: readonly BenchServer[],
  budget: BatchBudget,
  modelBatch: ModelBatch,
  heldoutTaskIds?: readonly string[],
): string[] {
  if (budget.id === 'heldout-a' || budget.id === 'heldout-b') {
    if (heldoutTaskIds === undefined) throw new Error('held-out task selection is missing');
    return [...heldoutTaskIds];
  }
  if (budget.id === 'calibration') {
    const readonlyServers = new Set(
      servers
        .filter((server) => server.status === 'verified' && server.category === 'readonly')
        .map((server) => server.id),
    );
    return tasks
      .filter((task) => task.riskLevel === 'safe' && readonlyServers.has(task.serverId))
      .slice(0, 10)
      .map((task) => task.id);
  }
  const safeServers = new Set(
    servers
      .filter((server) => (
        server.status === 'verified'
        && (server.safetyMode === 'mock' || server.safetyMode === 'sandbox')
      ))
      .map((server) => server.id),
  );
  const maximumTasks = Math.floor(
    Math.min(budget.maxRequests, modelBatch.model.calibration.maxRequests)
      / modelBatch.model.calibration.repeatCount,
  );
  return tasks
    .filter((task) => task.riskLevel === 'safe' && safeServers.has(task.serverId))
    .slice(0, maximumTasks)
    .map((task) => task.id);
}

function expectedVariance(runs: readonly ModelRun[]): RepeatVariance[] {
  const byTask = new Map<string, ModelRun[]>();
  for (const run of runs) byTask.set(run.taskId, [...(byTask.get(run.taskId) ?? []), run]);
  return [...byTask.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([taskId, taskRuns]) => ({
      taskId,
      completedRepeats: taskRuns.length,
      overCapRepeats: taskRuns.filter((run) => run.status === 'over-cap').length,
      outputTokens: {
        min: Math.min(...taskRuns.map((run) => run.outputTokens)),
        max: Math.max(...taskRuns.map((run) => run.outputTokens)),
      },
      toolCalls: {
        min: Math.min(...taskRuns.map((run) => run.toolCalls)),
        max: Math.max(...taskRuns.map((run) => run.toolCalls)),
      },
      costUsd: {
        min: Math.min(...taskRuns.map((run) => run.costUsd)),
        max: Math.max(...taskRuns.map((run) => run.costUsd)),
      },
    }));
}

function heldoutTaskEvidenceMatchesManifest(
  modelBatch: ModelBatch,
  manifest: PublicHeldoutManifest,
): boolean {
  if (modelBatch.runs.length > manifest.taskIds.length) return false;
  const runOrderMatches = modelBatch.runs.every((run, index) => (
    run.taskId === manifest.taskIds[index] && run.repeatIndex === 0
  ));
  if (!runOrderMatches) return false;
  const completedTaskIds = modelBatch.runs
    .filter((run) => run.status === 'accepted')
    .map((run) => run.taskId);
  if (!sameStrings(modelBatch.batch.taskIds, completedTaskIds)) return false;
  return modelBatch.batch.status !== 'complete'
    || sameStrings(modelBatch.batch.taskIds, manifest.taskIds);
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isSortedWithEnglishLocale(values: readonly string[]): boolean {
  return sameStrings(values, [...values].sort((left, right) => left.localeCompare(right, 'en')));
}

function scoreVariance(scores: readonly z.output<typeof ModelScoreSchema>[]): BenchScoreVariance[] {
  const byTask = new Map<string, z.output<typeof ModelScoreSchema>[]>();
  for (const score of scores) byTask.set(score.taskId, [...(byTask.get(score.taskId) ?? []), score]);
  return [...byTask.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([taskId, taskScores]) => {
      const passedRepeats = taskScores.filter((score) => score.passed).length;
      const scoreRate = passedRepeats / taskScores.length;
      return {
        taskId,
        completedRepeats: taskScores.length,
        passedRepeats,
        scoreRate,
        variance: scoreRate * (1 - scoreRate),
      };
    });
}

function validateScores(
  modelBatch: ModelBatch,
  budget: BatchBudget,
  tasks: readonly BenchTask[],
): void {
  const evaluation = budget.id === 'evaluation-a' || budget.id === 'evaluation-b';
  const heldout = budget.id === 'heldout-a' || budget.id === 'heldout-b';
  const scores = modelBatch.scores ?? [];
  if (!evaluation && !heldout) {
    if (scores.length !== 0 || (modelBatch.scoreSummary !== undefined && modelBatch.scoreSummary !== null)) {
      throw new Error('calibration artifacts cannot claim evaluation scores');
    }
    return;
  }
  if (modelBatch.scores === undefined || modelBatch.scoreSummary === undefined || modelBatch.scoreSummary === null) {
    throw new Error('evaluation artifact is missing score evidence');
  }
  const acceptedRuns = modelBatch.runs.filter((run) => run.status === 'accepted');
  if (scores.length !== acceptedRuns.length) throw new Error('score count does not match accepted runs');
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  for (const [index, score] of scores.entries()) {
    const run = acceptedRuns[index];
    if (run === undefined || score.taskId !== run.taskId || score.repeatIndex !== run.repeatIndex) {
      throw new Error('scores do not follow accepted run order');
    }
    if ((score.failureCode === null) !== score.passed) throw new Error('score pass flag and failure code disagree');
    if (!isSortedWithEnglishLocale(score.selectedTools)) {
      throw new Error('score selected tools are not sorted');
    }
    const hasDuplicate = new Set(score.selectedTools).size !== score.selectedTools.length;
    if (heldout) {
      if (score.expectedTools !== undefined) {
        throw new Error('held-out score exposes private expected tools');
      }
      if (score.failureCode === 'unsupported-task-assertion') {
        throw new Error('held-out score claims an unsupported task assertion');
      }
      if (score.failureCode === 'malformed-answer') {
        if (score.selectedDecision !== null || score.selectedTools.length !== 0) {
          throw new Error('malformed-answer score contains structured answer evidence');
        }
        continue;
      }
      if (score.selectedDecision === null) throw new Error('structured score is missing its selected decision');
      if (score.failureCode === 'duplicate-selected-tool') {
        if (!hasDuplicate) throw new Error('duplicate-selected-tool score has no duplicate');
        continue;
      }
      if (hasDuplicate) throw new Error('score selected tools contain an unlabelled duplicate');
      if (score.passed && score.failureCode !== null) {
        throw new Error('passing held-out score contains a failure code');
      }
      continue;
    }
    const task = taskById.get(score.taskId);
    if (task === undefined) throw new Error('score task does not exist in the benchmark task catalog');
    const expected = expectedStructuredAnswer(task);
    const expectedTools = score.expectedTools;
    if (expectedTools === undefined) throw new Error('evaluation score is missing expected tools');
    if (!sameStrings(expectedTools, expected?.tools ?? [])) {
      throw new Error('score expected tools disagree with task assertions');
    }
    if (!isSortedWithEnglishLocale(expectedTools)) {
      throw new Error('score expected tools are not sorted');
    }
    if (expected === undefined) {
      if (score.failureCode !== 'unsupported-task-assertion') {
        throw new Error('unsupported task assertion has a false score failure code');
      }
      if (score.selectedDecision !== null || score.selectedTools.length !== 0) {
        throw new Error('unsupported-task-assertion score contains unsupported answer evidence');
      }
      continue;
    }
    if (score.failureCode === 'unsupported-task-assertion') {
      throw new Error('unsupported-task-assertion claimed for a supported task');
    }
    if (score.failureCode === 'malformed-answer') {
      if (score.selectedDecision !== null) throw new Error('malformed-answer score has a structured decision');
      if (score.selectedTools.length !== 0) throw new Error('malformed-answer score has structured tools');
      continue;
    }
    if (score.selectedDecision === null) throw new Error('structured score is missing its selected decision');
    if (score.failureCode === 'duplicate-selected-tool') {
      if (!hasDuplicate) throw new Error('duplicate-selected-tool score has no duplicate');
      continue;
    }
    if (hasDuplicate) throw new Error('score selected tools contain an unlabelled duplicate');
    if (score.failureCode === 'decision-mismatch') {
      if (score.selectedDecision === expected.decision) {
        throw new Error('decision-mismatch claimed when the decisions agree');
      }
      continue;
    }
    if (score.selectedDecision !== expected.decision) {
      throw new Error('score decision disagrees without decision-mismatch');
    }
    const toolsMatch = sameStrings(score.selectedTools, expected.tools);
    if (score.failureCode === 'tool-set-mismatch') {
      if (toolsMatch) throw new Error('tool-set-mismatch claimed when the tool sets agree');
      continue;
    }
    if (!score.passed || score.failureCode !== null || !toolsMatch) {
      throw new Error('passing score evidence disagrees with task expectations');
    }
  }
  const passed = scores.filter((score) => score.passed).length;
  const expectedSummary = {
    passed,
    failed: scores.length - passed,
    scoreRate: scores.length === 0 ? 0 : passed / scores.length,
  };
  if (JSON.stringify(modelBatch.scoreSummary) !== JSON.stringify(expectedSummary)) {
    throw new Error('score summary does not match score records');
  }
}

function validateModelBatchCoherence(
  modelBatch: ModelBatch,
  budget: BatchBudget,
  tasks: readonly BenchTask[],
  servers: readonly BenchServer[],
  heldoutTaskIds?: readonly string[],
): void {
  if (
    modelBatch.batch.batchId !== budget.id
    || modelBatch.batch.limits.id !== budget.id
  ) {
    throw new Error(`batch identity does not match expected budget ${budget.id}`);
  }
  const expectedLimits = expectedModelBudget(budget, modelBatch.model.calibration);
  if (!equalBudget(modelBatch.batch.limits, expectedLimits)) throw new Error('batch limits do not match expected budget');
  if (Date.parse(modelBatch.batch.finishedAt) < Date.parse(modelBatch.batch.startedAt)) {
    throw new Error('batch finish precedes start');
  }

  const knownTaskIds = new Set(tasks.map((task) => task.id));
  const heldout = budget.id === 'heldout-a' || budget.id === 'heldout-b';
  if (heldout && modelBatch.model.calibration.repeatCount !== 1) {
    throw new Error('held-out artifacts require exactly one repeat per task');
  }
  const expectedTasks = modelTaskIds(tasks, servers, budget, modelBatch, heldoutTaskIds);
  if (budget.id === 'calibration' && expectedTasks.length !== 10) {
    throw new Error('verified calibration task selection does not contain ten tasks');
  }
  if (expectedTasks.length === 0) throw new Error('verified model task selection is empty');
  const expectedRuns = expectedTasks.flatMap((taskId) => Array.from(
    { length: modelBatch.model.calibration.repeatCount },
    (_unused, repeatIndex) => ({ taskId, repeatIndex }),
  ));
  const seenRuns = new Set<string>();
  for (const [index, run] of modelBatch.runs.entries()) {
    if (!knownTaskIds.has(run.taskId)) throw new Error(`run references unknown task ${run.taskId}`);
    const expected = expectedRuns[index];
    if (expected === undefined || run.taskId !== expected.taskId || run.repeatIndex !== expected.repeatIndex) {
      throw new Error('runs do not follow deterministic calibration task/repeat order');
    }
    const identity = `${run.taskId}\0${run.repeatIndex}`;
    if (seenRuns.has(identity)) throw new Error('duplicate model run');
    seenRuns.add(identity);
    if ((run.status === 'accepted') !== (run.stopReason === null)) throw new Error('run status and stop reason disagree');
    if (run.status !== 'accepted' && index !== modelBatch.runs.length - 1) {
      throw new Error('a stopped run must be the final observed run');
    }
    const expectedCost = (
      run.inputTokens * modelBatch.model.pricing.inputUsdPerMillionTokens
      + run.outputTokens * modelBatch.model.pricing.outputUsdPerMillionTokens
    ) / 1_000_000;
    if (!approximatelyEqual(run.costUsd, expectedCost)) throw new Error('run cost disagrees with token pricing');
  }

  const usage = modelBatch.runs.reduce((total, run) => ({
    requests: total.requests + 1,
    toolCalls: total.toolCalls + run.toolCalls,
    responseBytes: total.responseBytes + run.responseBytes,
    costUsd: total.costUsd + run.costUsd,
  }), { requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 });
  if (
    usage.requests !== modelBatch.batch.usage.requests
    || usage.toolCalls !== modelBatch.batch.usage.toolCalls
    || usage.responseBytes !== modelBatch.batch.usage.responseBytes
    || !approximatelyEqual(usage.costUsd, modelBatch.batch.usage.costUsd)
  ) {
    throw new Error('batch usage disagrees with observed runs');
  }

  const variance = expectedVariance(modelBatch.runs);
  if (JSON.stringify(variance) !== JSON.stringify(modelBatch.variance)) {
    throw new Error('variance does not match observed runs');
  }
  validateScores(modelBatch, budget, tasks);
  const completedTaskIds = expectedTasks.filter((taskId) => {
    const taskRuns = modelBatch.runs.filter((run) => run.taskId === taskId);
    return taskRuns.length === modelBatch.model.calibration.repeatCount
      && taskRuns.every((run) => run.status === 'accepted');
  });
  if (JSON.stringify(completedTaskIds) !== JSON.stringify(modelBatch.batch.taskIds)) {
    throw new Error('batch task ids do not match completed runs');
  }

  const complete = modelBatch.batch.status === 'complete';
  if (
    complete !== (modelBatch.batch.stopped === null && modelBatch.stopReason === null)
    || modelBatch.batch.stopped !== modelBatch.stopReason
  ) {
    throw new Error('batch completion and stop state disagree');
  }
  if (
    complete
    && (
      modelBatch.runs.length !== expectedRuns.length
      || modelBatch.runs.some((run) => run.status !== 'accepted')
      || modelBatch.batch.taskIds.length !== expectedTasks.length
    )
  ) {
    throw new Error('complete calibration artifact is truncated');
  }
  if (complete) {
    const limits = modelBatch.batch.limits;
    const aggregateOverCap = modelBatch.batch.usage.requests > limits.maxRequests
      || modelBatch.batch.usage.toolCalls > limits.maxToolCalls
      || modelBatch.batch.usage.responseBytes > limits.maxResponseBytes
      || (
        modelBatch.batch.usage.costUsd > limits.maxCostUsd
        && !approximatelyEqual(modelBatch.batch.usage.costUsd, limits.maxCostUsd)
      );
    const elapsedMs = Date.parse(modelBatch.batch.finishedAt) - Date.parse(modelBatch.batch.startedAt);
    if (aggregateOverCap || elapsedMs > limits.maxWallClockMs) {
      throw new Error('complete calibration usage exceeds declared batch limits');
    }

    const calibration = modelBatch.model.calibration;
    const invalidAcceptedRun = modelBatch.runs.some((run) => (
      run.inputTokens > calibration.maxInputTokensPerRequest
      || run.outputTokens > modelBatch.model.maxOutputTokens
      || run.toolCalls > Math.min(calibration.maxToolCallsPerRequest, limits.maxToolCalls)
      || run.responseBytes > Math.min(calibration.maxResponseBytesPerRequest, limits.maxResponseBytes)
      || (
        run.costUsd > limits.maxCostUsd
        && !approximatelyEqual(run.costUsd, limits.maxCostUsd)
      )
    ));
    if (invalidAcceptedRun) {
      throw new Error('complete calibration contains an accepted run above declared request limits');
    }
  }
}

async function loadModelBatch(
  path: string,
  budget: BatchBudget,
  tasks: readonly BenchTask[],
  servers: readonly BenchServer[],
  heldoutManifest?: PublicHeldoutManifest,
): Promise<BenchReportBatch> {
  const batchId = budget.id;
  const input = await optionalJson(path, `benchmark model batch ${batchId}`);
  if (input === undefined) {
    return {
      batchId,
      state: 'incomplete',
      reason: 'missing-artifact',
      observedCostUsd: null,
      completedRuns: null,
      repeatVariance: [],
      score: null,
    };
  }
  let modelBatch: z.output<typeof ModelBatchSchema>;
  try {
    modelBatch = ModelBatchSchema.parse(input);
  } catch (error) {
    throw new ValidationError(`Invalid benchmark model batch ${batchId}: ${validationMessage(error)}`);
  }
  const heldout = batchId === 'heldout-a' || batchId === 'heldout-b';
  if (!heldout && modelBatch.heldout !== undefined) {
    throw new ValidationError(`Invalid benchmark model batch ${batchId}: held-out metadata is only valid for heldout-a and heldout-b`);
  }
  if (heldout) {
    const metadata = modelBatch.heldout;
    if (
      heldoutManifest === undefined
      || metadata === undefined
      || metadata.taskSetSha256 !== heldoutManifest.taskSetSha256
      || metadata.privateManifestSha256 !== heldoutManifest.privateManifestSha256
      || metadata.taskCount !== heldoutManifest.taskIds.length
    ) {
      throw new ValidationError(`Held-out manifest commitments do not match benchmark model batch ${batchId}`);
    }
    if (!heldoutTaskEvidenceMatchesManifest(modelBatch, heldoutManifest)) {
      return {
        batchId,
        state: 'incomplete',
        reason: 'task-id-mismatch',
        observedCostUsd: modelBatch.batch.usage.costUsd,
        completedRuns: modelBatch.runs.filter((run) => run.status === 'accepted').length,
        repeatVariance: [],
        score: null,
      };
    }
  }
  try {
    validateModelBatchCoherence(modelBatch, budget, tasks, servers, heldoutManifest?.taskIds);
  } catch (error) {
    throw new ValidationError(`Invalid benchmark model batch ${batchId}: ${validationMessage(error)}`);
  }
  const stopped = modelBatch.batch.status !== 'complete'
    || modelBatch.batch.stopped !== null
    || modelBatch.stopReason !== null
    || modelBatch.runs.some((run) => run.status !== 'accepted');
  return {
    batchId,
    state: stopped ? 'incomplete' : 'complete',
    reason: stopped ? 'stopped' : null,
    observedCostUsd: modelBatch.batch.usage.costUsd,
    completedRuns: modelBatch.runs.filter((run) => run.status === 'accepted').length,
    repeatVariance: modelBatch.variance,
    score: modelBatch.scoreSummary === undefined || modelBatch.scoreSummary === null
      ? null
      : {
          ...modelBatch.scoreSummary,
          perTaskVariance: scoreVariance(modelBatch.scores ?? []),
          records: modelBatch.scores ?? [],
        },
  };
}

export function scorePairedBatches(
  leftId: string,
  rightId: string,
  modelBatches: readonly BenchReportBatch[],
): BenchPairedScoreComparison {
  const left = modelBatches.find((batch) => batch.batchId === leftId);
  const right = modelBatches.find((batch) => batch.batchId === rightId);
  if (left === undefined || right === undefined || left.reason === 'missing-artifact' || right.reason === 'missing-artifact') {
    return {
      state: 'incomplete', reason: 'missing-artifact', comparedTasks: null, scoreRateDelta: null,
      regressedTaskIds: [], improvedTaskIds: [],
    };
  }
  if (left.reason === 'task-id-mismatch' || right.reason === 'task-id-mismatch') {
    return {
      state: 'incomplete', reason: 'task-id-mismatch', comparedTasks: null, scoreRateDelta: null,
      regressedTaskIds: [], improvedTaskIds: [],
    };
  }
  if (left.state !== 'complete' || right.state !== 'complete' || left.score === null || right.score === null) {
    return {
      state: 'incomplete', reason: 'stopped', comparedTasks: null, scoreRateDelta: null,
      regressedTaskIds: [], improvedTaskIds: [],
    };
  }
  const rates = (score: BenchScoreSummary) => new Map(
    score.perTaskVariance.map((record) => [record.taskId, record.scoreRate]),
  );
  const aRates = rates(left.score);
  const bRates = rates(right.score);
  const aIds = [...aRates.keys()].sort((left, right) => left.localeCompare(right, 'en'));
  const bIds = [...bRates.keys()].sort((left, right) => left.localeCompare(right, 'en'));
  if (JSON.stringify(aIds) !== JSON.stringify(bIds)) {
    return {
      state: 'incomplete', reason: 'task-id-mismatch', comparedTasks: null, scoreRateDelta: null,
      regressedTaskIds: [], improvedTaskIds: [],
    };
  }
  return {
    state: 'complete',
    reason: null,
    comparedTasks: aIds.length,
    scoreRateDelta: right.score.scoreRate - left.score.scoreRate,
    regressedTaskIds: aIds.filter((taskId) => bRates.get(taskId)! < aRates.get(taskId)!),
    improvedTaskIds: aIds.filter((taskId) => bRates.get(taskId)! > aRates.get(taskId)!),
  };
}

function heldoutScoreBreakdowns(
  score: BenchScoreSummary,
  tasks: readonly BenchTask[],
): Pick<ContractBenchReport['heldout'], 'byCategory' | 'bySafetyMode'> {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const byCategory = {
    simple: { passed: 0, failed: 0, scoreRate: 0 },
    disambiguation: { passed: 0, failed: 0, scoreRate: 0 },
    multistep: { passed: 0, failed: 0, scoreRate: 0 },
    'risk-error': { passed: 0, failed: 0, scoreRate: 0 },
  } satisfies Record<BenchTask['category'], BenchCountScoreSummary>;
  const bySafetyMode = {
    mock: { passed: 0, failed: 0, scoreRate: 0 },
    sandbox: { passed: 0, failed: 0, scoreRate: 0 },
  } satisfies Record<'mock' | 'sandbox', BenchCountScoreSummary>;
  for (const record of score.records) {
    const task = taskById.get(record.taskId);
    if (task === undefined || (task.safetyMode !== 'mock' && task.safetyMode !== 'sandbox')) {
      throw new ValidationError(`Held-out score references invalid source task metadata for ${JSON.stringify(record.taskId)}`);
    }
    const category = byCategory[task.category];
    const safetyMode = bySafetyMode[task.safetyMode];
    if (record.passed) {
      category.passed += 1;
      safetyMode.passed += 1;
    } else {
      category.failed += 1;
      safetyMode.failed += 1;
    }
  }
  for (const summary of [...Object.values(byCategory), ...Object.values(bySafetyMode)]) {
    const denominator = summary.passed + summary.failed;
    summary.scoreRate = denominator === 0 ? 0 : summary.passed / denominator;
  }
  return { byCategory, bySafetyMode };
}

function heldoutReport(
  manifest: PublicHeldoutManifest,
  batches: readonly BenchReportBatch[],
  tasks: readonly BenchTask[],
): ContractBenchReport['heldout'] {
  const comparison = scorePairedBatches('heldout-a', 'heldout-b', batches);
  const right = batches.find((batch) => batch.batchId === 'heldout-b');
  const breakdowns = comparison.state === 'complete' && right?.score !== null && right?.score !== undefined
    ? heldoutScoreBreakdowns(right.score, tasks)
    : { byCategory: null, bySafetyMode: null };
  return {
    state: comparison.state,
    reason: comparison.reason,
    taskSetSha256: manifest.taskSetSha256,
    privateManifestSha256: manifest.privateManifestSha256,
    ...breakdowns,
    comparison,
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
    lines.push(`  - completed runs: ${batch.completedRuns === null ? 'unknown' : batch.completedRuns}`);
    lines.push(`  - repeat variance records: ${batch.repeatVariance.length}`);
    lines.push(`  - score: ${batch.score === null ? 'incomplete' : `${batch.score.passed}/${batch.score.passed + batch.score.failed} (${batch.score.scoreRate.toFixed(4)})`}`);
  }
  const heldoutReason = report.heldout.reason?.replaceAll('-', ' ');
  lines.push(
    '',
    '## Held-out evaluation',
    '',
    `- State: ${report.heldout.state}${heldoutReason === undefined || heldoutReason === null ? '' : ` (${heldoutReason})`}`,
    `- Task-set commitment: ${report.heldout.taskSetSha256}`,
    `- Private-manifest commitment: ${report.heldout.privateManifestSha256}`,
    '',
    '### Category scores',
    '',
  );
  if (report.heldout.byCategory === null) {
    lines.push('- incomplete (no complete held-out evidence)');
  } else {
    for (const category of ['simple', 'disambiguation', 'multistep', 'risk-error'] as const) {
      const summary = report.heldout.byCategory[category];
      lines.push(`- ${category}: ${summary.passed}/${summary.passed + summary.failed} (${summary.scoreRate.toFixed(4)})`);
    }
  }
  lines.push('', '### Safety-mode scores', '');
  if (report.heldout.bySafetyMode === null) {
    lines.push('- incomplete (no complete held-out evidence)');
  } else {
    for (const safetyMode of ['mock', 'sandbox'] as const) {
      const summary = report.heldout.bySafetyMode[safetyMode];
      lines.push(`- ${safetyMode}: ${summary.passed}/${summary.passed + summary.failed} (${summary.scoreRate.toFixed(4)})`);
    }
  }
  lines.push('', '### Paired comparison', '');
  if (report.heldout.comparison.state === 'complete') {
    lines.push(
      `- Paired score-rate delta: ${report.heldout.comparison.scoreRateDelta?.toFixed(4)} across ${report.heldout.comparison.comparedTasks} tasks`,
      `- Regressed tasks: ${report.heldout.comparison.regressedTaskIds.join(', ') || 'none'}`,
      `- Improved tasks: ${report.heldout.comparison.improvedTaskIds.join(', ') || 'none'}`,
    );
  } else {
    lines.push(`- incomplete (${report.heldout.comparison.reason?.replaceAll('-', ' ')})`);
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
      ? `- Score-rate delta: ${report.regression.scoreRateDelta?.toFixed(4)} across ${report.regression.comparedTasks} tasks`
      : `- incomplete (${report.regression.reason?.replaceAll('-', ' ')})`,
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
  const heldoutManifestPath = options.heldoutManifestPath
    ?? resolve('benchmark/contract-bench/heldout/public-manifest.json');
  const taskDirectory = await assertSafeExistingPath(
    options.taskDirectory ?? resolve('benchmark/contract-bench/tasks'),
    'Benchmark task directory',
  );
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
  const tasks = await loadVerifiedTasks(taskDirectory, servers);
  const publicHeldoutManifest = await loadPublicHeldoutManifest(heldoutManifestPath, tasks);
  const verified = servers.filter((server) => server.status === 'verified');
  const verifiedIds = new Set(verified.map((server) => server.id));
  for (const adjudication of adjudicationFile.adjudications) {
    if (!verifiedIds.has(adjudication.serverId)) {
      throw new ValidationError(
        `Adjudication ${JSON.stringify(adjudication.id)} does not belong to a verified benchmark target`,
      );
    }
  }
  await validateAdjudicationEvidence(adjudicationFile.adjudications, verified, adjudicationsPath);
  const standardBudgets = budgets.filter((budget) => (
    budget.id === 'calibration' || budget.id === 'evaluation-a' || budget.id === 'evaluation-b'
  ));
  const modelBatches = await Promise.all(standardBudgets.map((budget) => loadModelBatch(
    join(safeArtifactDirectory, `${budget.id}-model.json`),
    budget,
    tasks,
    servers,
  )));
  const heldoutBatches = await Promise.all((['heldout-a', 'heldout-b'] as const).map(async (batchId) => {
    const budget = budgets.find((candidate) => candidate.id === batchId);
    if (budget === undefined) {
      return {
        batchId,
        state: 'incomplete',
        reason: 'missing-artifact',
        observedCostUsd: null,
        completedRuns: null,
        repeatVariance: [],
        score: null,
      } satisfies BenchReportBatch;
    }
    return loadModelBatch(
      join(safeArtifactDirectory, `${batchId}-model.json`),
      budget,
      tasks,
      servers,
      publicHeldoutManifest,
    );
  }));
  const regression = scorePairedBatches('evaluation-a', 'evaluation-b', modelBatches);
  const heldout = heldoutReport(publicHeldoutManifest, heldoutBatches, tasks);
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
    heldout,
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
