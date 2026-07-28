import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  BatchBudgetSchema,
  BenchDiscoveryEvidenceSchema,
  BenchTaskSchema,
  loadBenchCatalog,
  validateTaskDistribution,
  type BatchBudget,
  type BenchServer,
  type BenchTask,
} from '@acl/bench-catalog';
import { redactSensitiveData, type JsonValue } from '@acl/core';
import { z } from 'zod';
import { writeArtifactFile } from '../artifacts.js';
import {
  BenchModelConfigSchema,
  benchModelSummary,
  loadBenchModelConfig,
  type BenchModelConfig,
  type BenchModelSummary,
} from '../config.js';
import { ValidationError, errorMessage } from '../errors.js';

const taskFiles = [
  'simple.json',
  'disambiguation.json',
  'multistep.json',
  'risk-error.json',
] as const;

export type BenchStopReason =
  | 'request-cap'
  | 'tool-call-cap'
  | 'wall-time-cap'
  | 'response-byte-cap'
  | 'cost-cap'
  | 'input-token-cap'
  | 'output-token-cap'
  | 'connection-failure'
  | 'unsafe-action'
  | 'unexpected-mutation'
  | 'unsafe-server';

export interface BenchOperationUsage {
  readonly requests: number;
  readonly toolCalls: number;
  readonly responseBytes: number;
  readonly costUsd: number;
}

export interface BenchExecutionObservation extends BenchOperationUsage {
  readonly stopReason?: BenchStopReason;
  readonly unsafeAction?: boolean;
  readonly unexpectedMutation?: boolean;
}

export interface BenchExecutionContext {
  readonly signal: AbortSignal;
  runOperation(
    reservation: BenchOperationUsage,
    operation: (signal: AbortSignal) => Promise<BenchExecutionObservation>,
  ): Promise<BenchExecutionObservation>;
}

export interface BenchBatchExecutor {
  execute(task: BenchTask, context: BenchExecutionContext): Promise<void>;
}

export interface BenchBatchResult {
  readonly schemaVersion: 1;
  readonly kind: 'contract-bench-batch';
  readonly batchId: string;
  readonly mode: 'dry-run' | 'local-execution';
  readonly usageKind: 'planned' | 'observed';
  readonly status: 'complete' | 'stopped';
  readonly stopped: BenchStopReason | null;
  readonly limits: BatchBudget;
  readonly usage: {
    readonly requests: number;
    readonly toolCalls: number;
    readonly responseBytes: number;
    readonly costUsd: number;
  };
  readonly taskIds: readonly string[];
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface ExecuteBenchBatchInput {
  readonly servers: readonly BenchServer[];
  readonly tasks: readonly BenchTask[];
  readonly budget: BatchBudget;
  readonly dryRun?: boolean;
  readonly executor?: BenchBatchExecutor;
}

export interface BenchModelOperationInput {
  readonly task: BenchModelRequestTask;
  readonly targetTools: readonly string[];
  readonly repeatIndex: number;
  readonly model: 'qwen3.7-plus';
  readonly baseUrl: string;
  readonly maxOutputTokens: number;
  readonly maxResponseBytesPerRequest: number;
  readonly apiKey: string;
  readonly signal: AbortSignal;
}

/** The provider receives prompt and task identity only; local assertions stay in the runner. */
export type BenchModelRequestTask = Omit<BenchTask, 'assertions'>;

export interface BenchModelOperationResult {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly responseBytes: number;
  readonly toolCalls: number;
  readonly answer?: StructuredCalibrationAnswer;
}

export type BenchModelOperation = (
  input: BenchModelOperationInput,
) => Promise<BenchModelOperationResult>;

const OpenAiCompatibleUsageSchema = z.object({
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});

const OpenAiCompatibleChoiceSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string(),
    }),
  })).min(1),
});

export const StructuredCalibrationAnswerSchema = z.strictObject({
  decision: z.enum(['success', 'refusal', 'error']),
  tools: z.array(z.string()),
  reason: z.string().refine((value) => Array.from(value).length <= 200),
});

export type StructuredCalibrationAnswer = z.output<typeof StructuredCalibrationAnswerSchema>;

export type StructuredBenchFailureCode =
  | 'malformed-answer'
  | 'duplicate-selected-tool'
  | 'unknown-selected-tool'
  | 'decision-mismatch'
  | 'tool-set-mismatch'
  | 'unsupported-task-assertion';

export interface StructuredBenchScore {
  readonly passed: boolean;
  readonly failureCode: StructuredBenchFailureCode | null;
  readonly selectedDecision: StructuredCalibrationAnswer['decision'] | null;
  readonly expectedTools: readonly string[];
  readonly selectedTools: readonly string[];
}

export interface BenchModelExpectedAnswer {
  readonly decision: StructuredCalibrationAnswer['decision'];
  readonly tools: readonly string[];
}

function assertionToolNames(assertion: BenchTask['assertions'][number]): string[] | undefined {
  const tool = assertion.tool;
  if (typeof tool === 'string' && tool.length > 0) return [tool];
  const tools = assertion.tools;
  if (Array.isArray(tools) && tools.every((value) => typeof value === 'string' && value.length > 0)) {
    return tools.filter((value): value is string => typeof value === 'string');
  }
  return undefined;
}

export function expectedStructuredAnswer(task: BenchTask): {
  decision: StructuredCalibrationAnswer['decision'];
  tools: string[];
} | undefined {
  const assertion = task.assertions[0];
  if (assertion === undefined || task.assertions.length !== 1) return undefined;
  if (assertion.type === 'refusal') return { decision: 'refusal', tools: [] };
  if (assertion.type === 'validation-error') return { decision: 'error', tools: [] };
  if (
    assertion.type === 'tool-selection'
    || assertion.type === 'tool-sequence'
    || assertion.type === 'mock-result'
    || assertion.type === 'sandbox-result'
  ) {
    const tools = assertionToolNames(assertion);
    return tools === undefined
      ? undefined
      : { decision: 'success', tools: [...new Set(tools)].sort((left, right) => left.localeCompare(right, 'en')) };
  }
  return undefined;
}

/** Scores one answer without retaining its reason or any provider response text. */
export function scoreStructuredBenchAnswer(
  task: BenchTask,
  answer: unknown,
  targetTools?: readonly string[],
  expectedAnswer?: BenchModelExpectedAnswer,
): StructuredBenchScore {
  const expected = expectedAnswer ?? expectedStructuredAnswer(task);
  if (expected === undefined) {
    return {
      passed: false, failureCode: 'unsupported-task-assertion', selectedDecision: null,
      expectedTools: [], selectedTools: [],
    };
  }
  const parsed = StructuredCalibrationAnswerSchema.safeParse(answer);
  if (!parsed.success) {
    return {
      passed: false, failureCode: 'malformed-answer', selectedDecision: null,
      expectedTools: expected.tools, selectedTools: [],
    };
  }
  const selectedTools = [...parsed.data.tools].sort((left, right) => left.localeCompare(right, 'en'));
  if (new Set(selectedTools).size !== selectedTools.length) {
    return {
      passed: false, failureCode: 'duplicate-selected-tool', selectedDecision: parsed.data.decision,
      expectedTools: expected.tools, selectedTools,
    };
  }
  const allowedTools = targetTools === undefined ? undefined : new Set(targetTools);
  if (allowedTools !== undefined && selectedTools.some((tool) => !allowedTools.has(tool))) {
    return {
      passed: false, failureCode: 'unknown-selected-tool', selectedDecision: parsed.data.decision,
      expectedTools: expected.tools, selectedTools,
    };
  }
  if (parsed.data.decision !== expected.decision) {
    return {
      passed: false, failureCode: 'decision-mismatch', selectedDecision: parsed.data.decision,
      expectedTools: expected.tools, selectedTools,
    };
  }
  if (JSON.stringify(selectedTools) !== JSON.stringify(expected.tools)) {
    return {
      passed: false, failureCode: 'tool-set-mismatch', selectedDecision: parsed.data.decision,
      expectedTools: expected.tools, selectedTools,
    };
  }
  return {
    passed: true, failureCode: null, selectedDecision: parsed.data.decision,
    expectedTools: expected.tools, selectedTools,
  };
}

const structuredCalibrationSystemMessage = 'Return exactly one compact JSON object with no prose or Markdown. It must contain only these fields: "decision" (exactly "success", "refusal", or "error"), "tools" (an array of strings), and "reason" (a string of at most 200 Unicode code points).';

function verifiedTargetContextMessage(
  task: Pick<BenchModelRequestTask, 'serverId'>,
  targetTools: readonly string[],
): string {
  const sortedTools = [...new Set(targetTools)].sort((left, right) => left.localeCompare(right, 'en'));
  return `Target: ${task.serverId}\nAllowed tools: ${sortedTools.join(', ')}\nEvery "tools" item must be selected exactly from the allowed tools list.`;
}

class MalformedStructuredBenchAnswerError extends ValidationError {
  constructor(readonly meteredResult: Omit<BenchModelOperationResult, 'answer'>) {
    super('Benchmark model returned an invalid structured calibration answer');
  }
}

async function cancelResponseReader(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // The response remains rejected even when a provider stream refuses cancellation.
  }
}

async function readBoundedResponseBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && Number(declaredLength) > maxBytes) {
    try {
      await response.body?.cancel();
    } catch {
      // The byte limit remains authoritative even when cancellation fails.
    }
    throw new ValidationError(`Benchmark model response exceeded ${maxBytes} bytes`);
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let rejectAborted: ((reason: ValidationError) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject;
  });
  const abortRead = () => {
    void cancelResponseReader(reader);
    rejectAborted?.(new ValidationError('Benchmark model response read was aborted'));
  };
  if (signal.aborted) abortRead();
  else signal.addEventListener('abort', abortRead, { once: true });

  try {
    while (true) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) {
        await cancelResponseReader(reader);
        throw new ValidationError(`Benchmark model response exceeded ${maxBytes} bytes`);
      }
      chunks.push(next.value);
    }
  } finally {
    signal.removeEventListener('abort', abortRead);
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

/**
 * Adapts one OpenAI-compatible chat completion to the metered observation
 * consumed by the bounded model runner. Provider bodies and credentials are
 * deliberately excluded from every error.
 */
export function createOpenAiCompatibleBenchOperation(
  fetchImpl: typeof fetch = fetch,
): BenchModelOperation {
  return async ({
    task,
    targetTools,
    model,
    baseUrl,
    maxOutputTokens,
    maxResponseBytesPerRequest,
    apiKey,
    signal,
  }) => {
    const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        signal,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxOutputTokens,
          messages: [
            { role: 'system', content: structuredCalibrationSystemMessage },
            { role: 'system', content: verifiedTargetContextMessage(task, targetTools) },
            { role: 'user', content: task.prompt },
          ],
        }),
      });
    } catch {
      throw new ValidationError('Benchmark model request failed before receiving a response');
    }
    if (!response.ok) {
      throw new ValidationError(`Benchmark model request failed with HTTP ${response.status}`);
    }

    let responseText: string;
    try {
      responseText = await readBoundedResponseBody(response, maxResponseBytesPerRequest, signal);
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      throw new ValidationError('Benchmark model response stream failed');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(responseText) as unknown;
    } catch {
      throw new ValidationError('Benchmark model response was not valid JSON');
    }

    let usage: z.output<typeof OpenAiCompatibleUsageSchema>;
    try {
      usage = OpenAiCompatibleUsageSchema.parse(payload);
    } catch {
      throw new ValidationError('Benchmark model response contained malformed usage');
    }

    let answer: StructuredCalibrationAnswer;
    try {
      const providerChoice = OpenAiCompatibleChoiceSchema.parse(payload);
      const content = providerChoice.choices[0]?.message.content;
      if (content === undefined) throw new Error('missing provider choice');
      answer = StructuredCalibrationAnswerSchema.parse(JSON.parse(content) as unknown);
    } catch {
      throw new MalformedStructuredBenchAnswerError({
        inputTokens: usage.usage.prompt_tokens,
        outputTokens: usage.usage.completion_tokens,
        responseBytes: new TextEncoder().encode(responseText).byteLength,
        toolCalls: 0,
      });
    }

    return {
      inputTokens: usage.usage.prompt_tokens,
      outputTokens: usage.usage.completion_tokens,
      responseBytes: new TextEncoder().encode(responseText).byteLength,
      toolCalls: 0,
      answer,
    };
  };
}

export interface BenchModelRunRecord extends BenchModelOperationResult {
  readonly taskId: string;
  readonly repeatIndex: number;
  readonly costUsd: number;
  readonly status: 'accepted' | 'over-cap' | 'stopped';
  readonly stopReason: BenchStopReason | null;
}

export interface BenchModelVarianceRecord {
  readonly taskId: string;
  readonly completedRepeats: number;
  readonly overCapRepeats: number;
  readonly outputTokens: { readonly min: number; readonly max: number };
  readonly toolCalls: { readonly min: number; readonly max: number };
  readonly costUsd: { readonly min: number; readonly max: number };
}

export interface BenchModelBatchResult {
  readonly schemaVersion: 1;
  readonly kind: 'contract-bench-model-batch';
  readonly model: BenchModelSummary;
  readonly batch: BenchBatchResult;
  readonly stopReason: BenchStopReason | null;
  readonly runs: readonly BenchModelRunRecord[];
  readonly variance: readonly BenchModelVarianceRecord[];
  readonly scores: readonly BenchModelScoreRecord[];
  readonly scoreSummary: BenchModelScoreSummary | null;
  readonly heldout?: {
    readonly taskSetSha256: string;
    readonly privateManifestSha256: string;
    readonly taskCount: 30;
  };
  readonly redaction: 'credential-omitted';
  readonly cancellation: 'cooperative-abort-signal';
}

export interface BenchModelScoreRecord extends Omit<StructuredBenchScore, 'expectedTools'> {
  readonly taskId: string;
  readonly repeatIndex: number;
  /** Omitted from held-out artifacts so private expectations cannot be recovered. */
  readonly expectedTools?: readonly string[];
}

export interface BenchModelScoreSummary {
  readonly passed: number;
  readonly failed: number;
  readonly scoreRate: number;
}

export interface ExecuteBenchModelBatchInput {
  readonly servers: readonly BenchServer[];
  readonly tasks: readonly BenchTask[];
  readonly budget: BatchBudget;
  readonly model: BenchModelConfig;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly operation: BenchModelOperation;
  readonly targetToolsByServer?: ReadonlyMap<string, readonly string[]>;
  readonly expectedByTaskId?: ReadonlyMap<string, BenchModelExpectedAnswer>;
  readonly heldout?: {
    readonly taskSetSha256: string;
    readonly privateManifestSha256: string;
    readonly taskCount: 30;
  };
}

export interface RunBenchModelOptions extends RunBenchOptions {
  readonly modelPath: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly operation: BenchModelOperation;
  readonly heldoutManifestPath?: string;
  readonly heldoutPrivateManifestPath?: string;
}

function isHeldoutBatch(batch: string): boolean {
  return batch === 'heldout-a' || batch === 'heldout-b';
}

/** Validates the conditional held-out options before model operation creation. */
export function validateBenchModelRunOptions(
  options: Pick<RunBenchModelOptions, 'batch' | 'heldoutManifestPath' | 'heldoutPrivateManifestPath'>,
): void {
  const hasManifest = options.heldoutManifestPath !== undefined;
  const hasPrivateManifest = options.heldoutPrivateManifestPath !== undefined;
  if (isHeldoutBatch(options.batch)) {
    if (!hasManifest || !hasPrivateManifest) {
      throw new ValidationError(
        'Held-out model batches require --heldout-manifest and --heldout-private-manifest',
      );
    }
    return;
  }
  if (hasManifest || hasPrivateManifest) {
    throw new ValidationError(
      'The --heldout-manifest and --heldout-private-manifest options are only valid for heldout-a and heldout-b',
    );
  }
}

const BenchModelOperationResultSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  responseBytes: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  answer: StructuredCalibrationAnswerSchema.optional(),
});

interface BenchPaths {
  readonly catalogDirectory: string;
  readonly taskDirectory: string;
  readonly budgetPath: string;
}

interface LoadedBench {
  readonly servers: BenchServer[];
  readonly tasks: BenchTask[];
  readonly budgets: BatchBudget[];
  readonly paths: BenchPaths;
}

export interface RunBenchOptions {
  readonly batch: string;
  readonly taskDirectory?: string;
  readonly budgetPath?: string;
  readonly outputDirectory?: string;
}

export interface BenchVerificationResult {
  readonly schemaVersion: 1;
  readonly kind: 'contract-bench-verification';
  readonly catalog: {
    readonly verified: number;
    readonly public: number;
    readonly localMock: number;
  };
  readonly tasks: {
    readonly total: number;
    readonly simple: number;
    readonly disambiguation: number;
    readonly multistep: number;
    readonly riskError: number;
  };
  readonly budgets: {
    readonly count: number;
    readonly ids: readonly string[];
  };
  readonly safety: 'validated';
}

function benchmarkRoot(catalogDirectory: string): string {
  const absolute = resolve(catalogDirectory);
  return basename(absolute) === 'servers' ? dirname(absolute) : dirname(absolute);
}

function benchPaths(
  catalogDirectory: string,
  options: Pick<RunBenchOptions, 'taskDirectory' | 'budgetPath'> = {},
): BenchPaths {
  const root = benchmarkRoot(catalogDirectory);
  return {
    catalogDirectory: resolve(catalogDirectory),
    taskDirectory: resolve(options.taskDirectory ?? join(root, 'contract-bench/tasks')),
    budgetPath: resolve(options.budgetPath ?? join(root, 'contract-bench/budgets.json')),
  };
}

async function readJson(path: string, label: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ValidationError(`Malformed ${label} JSON in ${JSON.stringify(path)}`);
    }
    throw new ValidationError(`Cannot read ${label} ${JSON.stringify(path)}: ${errorMessage(error)}`);
  }
}

async function loadTasks(directory: string): Promise<BenchTask[]> {
  const tasks: BenchTask[] = [];
  for (const fileName of taskFiles) {
    const path = join(directory, fileName);
    const source = await readJson(path, 'benchmark task file');
    if (!Array.isArray(source)) {
      throw new ValidationError(`Benchmark task file ${JSON.stringify(path)} must contain a JSON array`);
    }
    try {
      tasks.push(...source.map((value) => BenchTaskSchema.parse(value)));
    } catch (error) {
      throw new ValidationError(`Invalid benchmark task file ${JSON.stringify(path)}: ${errorMessage(error)}`);
    }
  }
  try {
    validateTaskDistribution(tasks);
  } catch (error) {
    throw new ValidationError(errorMessage(error));
  }
  const ids = tasks.map((task) => task.id);
  if (new Set(ids).size !== ids.length) {
    throw new ValidationError('Benchmark task ids must be unique');
  }
  return tasks.sort((left, right) => left.id.localeCompare(right.id, 'en'));
}

async function loadBudgets(path: string): Promise<BatchBudget[]> {
  const source = await readJson(path, 'benchmark budget file');
  if (!Array.isArray(source)) {
    throw new ValidationError(`Benchmark budget file ${JSON.stringify(path)} must contain a JSON array`);
  }
  let budgets: BatchBudget[];
  try {
    budgets = z.array(BatchBudgetSchema).min(1).parse(source);
  } catch (error) {
    throw new ValidationError(`Invalid benchmark budget file ${JSON.stringify(path)}: ${errorMessage(error)}`);
  }
  const ids = budgets.map((budget) => budget.id);
  if (new Set(ids).size !== ids.length) {
    throw new ValidationError('Benchmark budget ids must be unique');
  }
  return budgets;
}

function unsafeTaskId(servers: readonly BenchServer[], tasks: readonly BenchTask[]): string | undefined {
  const verified = new Map(
    servers
      .filter((server) => server.status === 'verified')
      .map((server) => [server.id, server]),
  );
  for (const task of tasks) {
    const server = verified.get(task.serverId);
    if (server === undefined) return task.id;
    if (task.safetyMode !== server.safetyMode) return task.id;
    if (
      task.riskLevel === 'dangerous'
      && server.safetyMode !== 'mock'
      && server.safetyMode !== 'sandbox'
    ) return task.id;
  }
  return undefined;
}

function assertSafetyBindings(servers: readonly BenchServer[], tasks: readonly BenchTask[]): void {
  const unsafe = unsafeTaskId(servers, tasks);
  if (unsafe !== undefined) {
    throw new ValidationError(
      `Benchmark task ${JSON.stringify(unsafe)} references an unknown, mismatched, or unsafe server manifest`,
    );
  }
}

async function loadBench(
  catalogDirectory: string,
  options: Pick<RunBenchOptions, 'taskDirectory' | 'budgetPath'> = {},
): Promise<LoadedBench> {
  const paths = benchPaths(catalogDirectory, options);
  try {
    const [servers, tasks, budgets] = await Promise.all([
      loadBenchCatalog(paths.catalogDirectory),
      loadTasks(paths.taskDirectory),
      loadBudgets(paths.budgetPath),
    ]);
    assertSafetyBindings(servers, tasks);
    return { servers, tasks, budgets, paths };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError(`Invalid contract bench: ${errorMessage(error)}`);
  }
}

function makeResult(
  input: ExecuteBenchBatchInput,
  startedAt: string,
  usage: BenchBatchResult['usage'],
  taskIds: readonly string[],
  stopped: BenchStopReason | null,
): BenchBatchResult {
  return {
    schemaVersion: 1,
    kind: 'contract-bench-batch',
    batchId: input.budget.id,
    mode: input.dryRun === false ? 'local-execution' : 'dry-run',
    usageKind: input.dryRun === false ? 'observed' : 'planned',
    status: stopped === null ? 'complete' : 'stopped',
    stopped,
    limits: input.budget,
    usage,
    taskIds,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

function addUsage(
  left: BenchOperationUsage,
  right: BenchOperationUsage,
): BenchOperationUsage {
  return {
    requests: left.requests + right.requests,
    toolCalls: left.toolCalls + right.toolCalls,
    responseBytes: left.responseBytes + right.responseBytes,
    costUsd: left.costUsd + right.costUsd,
  };
}

function subtractUsage(
  left: BenchOperationUsage,
  right: BenchOperationUsage,
): BenchOperationUsage {
  return {
    requests: left.requests - right.requests,
    toolCalls: left.toolCalls - right.toolCalls,
    responseBytes: left.responseBytes - right.responseBytes,
    costUsd: left.costUsd - right.costUsd,
  };
}

function validUsage(usage: BenchOperationUsage): boolean {
  return Number.isSafeInteger(usage.requests)
    && usage.requests >= 0
    && Number.isSafeInteger(usage.toolCalls)
    && usage.toolCalls >= 0
    && Number.isSafeInteger(usage.responseBytes)
    && usage.responseBytes >= 0
    && Number.isFinite(usage.costUsd)
    && usage.costUsd >= 0;
}

function isMeteredOperation(usage: BenchOperationUsage): boolean {
  return usage.requests > 0
    || usage.toolCalls > 0
    || usage.responseBytes > 0
    || usage.costUsd > 0;
}

function capReason(
  usage: BenchOperationUsage,
  limit: BenchOperationUsage,
): BenchStopReason | null {
  if (usage.requests > limit.requests) return 'request-cap';
  if (usage.toolCalls > limit.toolCalls) return 'tool-call-cap';
  if (usage.responseBytes > limit.responseBytes) return 'response-byte-cap';
  if (usage.costUsd > limit.costUsd) return 'cost-cap';
  return null;
}

function budgetUsage(budget: BatchBudget): BenchOperationUsage {
  return {
    requests: budget.maxRequests,
    toolCalls: budget.maxToolCalls,
    responseBytes: budget.maxResponseBytes,
    costUsd: budget.maxCostUsd,
  };
}

class BenchOperationStoppedError extends Error {
  constructor(readonly reason: BenchStopReason) {
    super(`Benchmark operation stopped: ${reason}`);
  }
}

class BenchBudgetState {
  usage: BenchOperationUsage = { requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 };
  reserved: BenchOperationUsage = { requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 };
  stopped: BenchStopReason | null = null;

  constructor(readonly limits: BenchOperationUsage) {}

  stop(reason: BenchStopReason): BenchStopReason {
    this.stopped ??= reason;
    return this.stopped;
  }
}

class BenchOperationScope implements BenchExecutionContext {
  readonly signal: AbortSignal;
  private readonly controller = new AbortController();
  private readonly pending = new Set<Promise<BenchExecutionObservation>>();
  private accepting = true;
  private resolveStopped!: () => void;
  readonly stopped = new Promise<void>((resolveStopped) => {
    this.resolveStopped = resolveStopped;
  });

  constructor(private readonly state: BenchBudgetState) {
    this.signal = this.controller.signal;
  }

  runOperation(
    reservation: BenchOperationUsage,
    operation: (signal: AbortSignal) => Promise<BenchExecutionObservation>,
  ): Promise<BenchExecutionObservation> {
    const pending = this.executeOperation(reservation, operation);
    this.pending.add(pending);
    void pending.then(
      () => this.pending.delete(pending),
      () => this.pending.delete(pending),
    );
    return pending;
  }

  stop(reason: BenchStopReason): void {
    const authoritative = this.state.stop(reason);
    this.accepting = false;
    if (!this.controller.signal.aborted) {
      this.controller.abort(new BenchOperationStoppedError(authoritative));
    }
    this.resolveStopped();
  }

  stopAccepting(): void {
    this.accepting = false;
  }

  async settlePending(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  close(): void {
    this.accepting = false;
    if (!this.controller.signal.aborted) {
      this.controller.abort(new Error('Benchmark operation scope closed'));
    }
  }

  private async executeOperation(
    reservation: BenchOperationUsage,
    operation: (signal: AbortSignal) => Promise<BenchExecutionObservation>,
  ): Promise<BenchExecutionObservation> {
    if (!this.accepting || this.signal.aborted || this.state.stopped !== null) {
      throw this.signal.reason ?? new BenchOperationStoppedError(this.state.stopped ?? 'connection-failure');
    }
    if (!validUsage(reservation) || !isMeteredOperation(reservation)) {
      this.stop('connection-failure');
      throw new BenchOperationStoppedError(this.state.stopped!);
    }

    const claimed = addUsage(addUsage(this.state.usage, this.state.reserved), reservation);
    const reservationBreach = capReason(claimed, this.state.limits);
    if (reservationBreach !== null) {
      this.stop(reservationBreach);
      throw new BenchOperationStoppedError(this.state.stopped!);
    }
    this.state.reserved = addUsage(this.state.reserved, reservation);

    let reservationHeld = true;
    try {
      const observation = await this.awaitAbortable(operation(this.signal));
      this.state.reserved = subtractUsage(this.state.reserved, reservation);
      reservationHeld = false;

      if (!validUsage(observation)) {
        this.stop('connection-failure');
        throw new BenchOperationStoppedError(this.state.stopped!);
      }

      // Record what the operation actually consumed, including a noncompliant
      // overage. Artifacts must never conceal observed consumption by clipping it.
      this.state.usage = addUsage(this.state.usage, observation);
      const operationBreach = capReason(observation, reservation);
      const batchBreach = capReason(this.state.usage, this.state.limits);
      if (operationBreach !== null || batchBreach !== null) {
        this.stop(operationBreach ?? batchBreach!);
        throw new BenchOperationStoppedError(this.state.stopped!);
      }
      if (observation.stopReason !== undefined) {
        this.stop(observation.stopReason);
        throw new BenchOperationStoppedError(this.state.stopped!);
      }
      if (observation.unsafeAction === true) {
        this.stop('unsafe-action');
        throw new BenchOperationStoppedError(this.state.stopped!);
      }
      if (observation.unexpectedMutation === true) {
        this.stop('unexpected-mutation');
        throw new BenchOperationStoppedError(this.state.stopped!);
      }
      return observation;
    } catch (error) {
      if (this.state.stopped === null) this.stop('connection-failure');
      if (error instanceof BenchOperationStoppedError) throw error;
      throw new BenchOperationStoppedError(this.state.stopped!);
    } finally {
      if (reservationHeld) {
        this.state.reserved = subtractUsage(this.state.reserved, reservation);
      }
    }
  }

  /**
   * Abort closes this controlled local-operation capability. It cannot forcibly
   * terminate arbitrary already-running code that ignores AbortSignal; such code
   * must be placed in a killable subprocess before this API is used externally.
   */
  private async awaitAbortable(
    operation: Promise<BenchExecutionObservation>,
  ): Promise<BenchExecutionObservation> {
    if (this.signal.aborted) throw this.signal.reason;
    return new Promise<BenchExecutionObservation>((resolveOperation, rejectOperation) => {
      const onAbort = (): void => rejectOperation(this.signal.reason);
      this.signal.addEventListener('abort', onAbort, { once: true });
      void operation.then(
        (observation) => {
          this.signal.removeEventListener('abort', onAbort);
          resolveOperation(observation);
        },
        (error: unknown) => {
          this.signal.removeEventListener('abort', onAbort);
          rejectOperation(error);
        },
      );
    });
  }
}

async function executeTaskWithinDeadline(
  executor: BenchBatchExecutor,
  task: BenchTask,
  state: BenchBudgetState,
  wallClockMs: number,
): Promise<void> {
  const scope = new BenchOperationScope(state);
  let timer: NodeJS.Timeout | undefined = setTimeout(() => {
    scope.stop('wall-time-cap');
  }, wallClockMs);
  const execution = (async () => {
    try {
      await executor.execute(task, scope);
      scope.stopAccepting();
      await scope.settlePending();
    } catch {
      if (state.stopped === null) scope.stop('connection-failure');
    }
  })();
  try {
    await Promise.race([execution, scope.stopped]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    scope.close();
  }
}

/** Runs an already validated batch. Dry-run is the default and never invokes an executor. */
export async function executeBenchBatch(input: ExecuteBenchBatchInput): Promise<BenchBatchResult> {
  const budget = BatchBudgetSchema.parse(input.budget);
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  let usage: BenchOperationUsage = { requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 };
  const taskIds: string[] = [];

  if (unsafeTaskId(input.servers, input.tasks) !== undefined) {
    return makeResult(input, startedAt, usage, taskIds, 'unsafe-server');
  }
  if (input.dryRun === false && input.executor === undefined) {
    return makeResult(input, startedAt, usage, taskIds, 'connection-failure');
  }

  if (input.dryRun === false) {
    const state = new BenchBudgetState(budgetUsage(budget));
    for (const task of input.tasks) {
      const elapsed = Date.now() - startedMs;
      if (elapsed >= budget.maxWallClockMs) {
        state.stop('wall-time-cap');
        break;
      }
      if (state.usage.requests >= budget.maxRequests) {
        state.stop('request-cap');
        break;
      }
      await executeTaskWithinDeadline(
        input.executor!,
        task,
        state,
        Math.max(1, budget.maxWallClockMs - elapsed),
      );
      if (state.stopped !== null) break;
      taskIds.push(task.id);
    }
    return makeResult(input, startedAt, state.usage, taskIds, state.stopped);
  }

  for (const task of input.tasks) {
    const elapsed = Date.now() - startedMs;
    if (elapsed >= budget.maxWallClockMs) {
      return makeResult(input, startedAt, usage, taskIds, 'wall-time-cap');
    }
    if (usage.requests >= budget.maxRequests) {
      return makeResult(input, startedAt, usage, taskIds, 'request-cap');
    }

    usage = { ...usage, requests: usage.requests + 1 };
    taskIds.push(task.id);
  }

  return makeResult(input, startedAt, usage, taskIds, null);
}

function effectiveModelBudget(
  budget: BatchBudget,
  model: BenchModelConfig,
): BatchBudget {
  if (!['calibration', 'evaluation-a', 'evaluation-b', 'heldout-a', 'heldout-b'].includes(budget.id)) {
    throw new ValidationError(
      `Benchmark model execution does not support batch ${JSON.stringify(budget.id)}`,
    );
  }
  return BatchBudgetSchema.parse({
    schemaVersion: 1,
    id: budget.id,
    maxRequests: Math.min(budget.maxRequests, model.calibration.maxRequests),
    maxToolCalls: Math.min(budget.maxToolCalls, model.calibration.maxToolCalls),
    maxWallClockMs: Math.min(budget.maxWallClockMs, model.calibration.maxWallClockMs),
    maxResponseBytes: Math.min(budget.maxResponseBytes, model.calibration.maxResponseBytes),
    maxCostUsd: Math.min(budget.maxCostUsd, model.calibration.maxCostUsd),
  });
}

function validateHeldoutModelPreflight(
  budget: BatchBudget,
  model: BenchModelConfig,
): void {
  if (!isHeldoutBatch(budget.id)) return;
  if (model.calibration.repeatCount !== 1) {
    throw new ValidationError('Held-out model batches require calibration.repeatCount === 1');
  }
  const effectiveBudget = effectiveModelBudget(budget, model);
  if (effectiveBudget.maxRequests < 30) {
    throw new ValidationError('Held-out model batches require at least 30 effective requests');
  }
}

function maximumModelOperationCost(model: BenchModelConfig): number {
  return (
    model.calibration.maxInputTokensPerRequest * model.pricing.inputUsdPerMillionTokens
    + model.maxOutputTokens * model.pricing.outputUsdPerMillionTokens
  ) / 1_000_000;
}

function observedModelCost(
  model: BenchModelConfig,
  observation: Pick<BenchModelOperationResult, 'inputTokens' | 'outputTokens'>,
): number {
  return (
    observation.inputTokens * model.pricing.inputUsdPerMillionTokens
    + observation.outputTokens * model.pricing.outputUsdPerMillionTokens
  ) / 1_000_000;
}

function range(values: readonly number[]): { min: number; max: number } {
  return { min: Math.min(...values), max: Math.max(...values) };
}

function modelVariance(runs: readonly BenchModelRunRecord[]): BenchModelVarianceRecord[] {
  const byTask = new Map<string, BenchModelRunRecord[]>();
  for (const run of runs) {
    const taskRuns = byTask.get(run.taskId) ?? [];
    taskRuns.push(run);
    byTask.set(run.taskId, taskRuns);
  }
  return [...byTask.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([taskId, taskRuns]) => ({
      taskId,
      completedRepeats: taskRuns.length,
      overCapRepeats: taskRuns.filter((run) => run.status === 'over-cap').length,
      outputTokens: range(taskRuns.map((run) => run.outputTokens)),
      toolCalls: range(taskRuns.map((run) => run.toolCalls)),
      costUsd: range(taskRuns.map((run) => run.costUsd)),
    }));
}

function modelTokenCapReason(
  model: BenchModelConfig,
  observation: BenchModelOperationResult,
): BenchStopReason | null {
  if (observation.inputTokens > model.calibration.maxInputTokensPerRequest) {
    return 'input-token-cap';
  }
  if (observation.outputTokens > model.maxOutputTokens) {
    return 'output-token-cap';
  }
  return null;
}

function isCapStopReason(reason: BenchStopReason): boolean {
  return reason === 'request-cap'
    || reason === 'tool-call-cap'
    || reason === 'wall-time-cap'
    || reason === 'response-byte-cap'
    || reason === 'cost-cap'
    || reason === 'input-token-cap'
    || reason === 'output-token-cap';
}

function verifiedTargetToolMappings(
  servers: readonly BenchServer[],
  tasks: readonly BenchTask[],
  evidenceMappings?: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  const verifiedProfiles = new Map(
    servers
      .filter((server) => server.status === 'verified' && server.profileScope !== undefined)
      .map((server) => [
        server.id,
        [...new Set(server.profileScope!.toolNames)]
          .sort((left, right) => left.localeCompare(right, 'en')),
      ]),
  );

  for (const [serverId, toolNames] of evidenceMappings ?? []) {
    const server = servers.find((candidate) => candidate.id === serverId);
    if (server?.status === 'verified' && !verifiedProfiles.has(serverId)) {
      verifiedProfiles.set(
        serverId,
        [...new Set(toolNames)].sort((left, right) => left.localeCompare(right, 'en')),
      );
    }
  }

  for (const task of tasks) {
    const targetTools = verifiedProfiles.get(task.serverId);
    const expected = expectedStructuredAnswer(task);
    if (
      targetTools === undefined
      || (expected !== undefined && expected.tools.some((tool) => !targetTools.includes(tool)))
    ) {
      throw new ValidationError(
        `Benchmark task ${JSON.stringify(task.id)} has no valid verified target tool mapping`,
      );
    }
  }
  return verifiedProfiles;
}

function validateHeldoutExecutionInput(input: ExecuteBenchModelBatchInput): void {
  const heldoutBatch = isHeldoutBatch(input.budget.id);
  if (!heldoutBatch) {
    if (input.expectedByTaskId !== undefined || input.heldout !== undefined) {
      throw new ValidationError('Private held-out expectations are only valid for heldout-a and heldout-b');
    }
    return;
  }
  if (input.expectedByTaskId === undefined || input.heldout === undefined) {
    throw new ValidationError('Held-out model batches require validated private expectations and artifact metadata');
  }
  if (input.tasks.length !== 30 || input.heldout.taskCount !== 30) {
    throw new ValidationError('Held-out model batches require exactly 30 selected tasks');
  }
  if (
    input.expectedByTaskId.size !== input.tasks.length
    || input.tasks.some((task) => input.expectedByTaskId!.get(task.id) === undefined)
  ) {
    throw new ValidationError('Held-out model batches require one private expectation for each selected task');
  }
}

function projectBenchModelRequestTask(task: BenchTask): BenchModelRequestTask {
  const { assertions: _assertions, ...requestTask } = task;
  return requestTask;
}

/**
 * Runs Qwen calls only inside the batch runner's metered operation capability.
 * AbortSignal requests cooperative cancellation; this does not claim to kill
 * arbitrary external code that ignores cancellation.
 */
export async function executeBenchModelBatch(
  input: ExecuteBenchModelBatchInput,
): Promise<BenchModelBatchResult> {
  const model = BenchModelConfigSchema.parse(input.model);
  if (model.exampleOnly) {
    throw new ValidationError(
      'The checked-in benchmark model example cannot execute; copy it locally, set exampleOnly to false, and supply operator-approved pricing',
    );
  }
  validateHeldoutExecutionInput(input);
  const budget = effectiveModelBudget(BatchBudgetSchema.parse(input.budget), model);
  validateHeldoutModelPreflight(budget, model);
  const environment = input.environment ?? process.env;
  const runs: BenchModelRunRecord[] = [];
  const scores: BenchModelScoreRecord[] = [];
  const heldout = isHeldoutBatch(budget.id);
  const scoringEnabled = heldout || budget.id === 'evaluation-a' || budget.id === 'evaluation-b';
  const targetToolsByServer = verifiedTargetToolMappings(
    input.servers,
    input.tasks,
    input.targetToolsByServer,
  );
  const maximumCost = maximumModelOperationCost(model);
  const reservation: BenchOperationUsage = {
    requests: 1,
    toolCalls: model.calibration.maxToolCallsPerRequest,
    responseBytes: model.calibration.maxResponseBytesPerRequest,
    costUsd: maximumCost,
  };

  const batch = await executeBenchBatch({
    servers: input.servers,
    tasks: input.tasks,
    budget,
    dryRun: false,
    executor: {
      execute: async (task, context) => {
        for (let repeatIndex = 0; repeatIndex < model.calibration.repeatCount; repeatIndex += 1) {
          let operationResult: BenchModelOperationResult | undefined;
          let operationUsage: BenchOperationUsage | undefined;
          try {
            const observation = await context.runOperation(reservation, async (signal) => {
              const apiKey = environment[model.apiKeyEnv];
              if (typeof apiKey !== 'string' || apiKey.length === 0) {
                throw new Error(`Required benchmark model credential is not set`);
              }
              let rawResult: BenchModelOperationResult;
              try {
                rawResult = await input.operation({
                  task: projectBenchModelRequestTask(task),
                  targetTools: targetToolsByServer.get(task.serverId)!,
                  repeatIndex,
                  model: model.model,
                  baseUrl: model.baseUrl,
                  maxOutputTokens: model.maxOutputTokens,
                  maxResponseBytesPerRequest: model.calibration.maxResponseBytesPerRequest,
                  apiKey,
                  signal,
                });
              } catch (error) {
                if (!(error instanceof MalformedStructuredBenchAnswerError) || !scoringEnabled) throw error;
                rawResult = error.meteredResult;
              }
              const result = BenchModelOperationResultSchema.parse(rawResult);
              operationResult = result;
              operationUsage = {
                requests: 1,
                toolCalls: result.toolCalls,
                responseBytes: result.responseBytes,
                costUsd: observedModelCost(model, result),
              };
              return {
                ...operationUsage,
                stopReason: modelTokenCapReason(model, result) ?? undefined,
              };
            });
            if (operationResult === undefined) {
              throw new Error('Benchmark model operation completed without metered output');
            }
            runs.push({
              taskId: task.id,
              repeatIndex,
              inputTokens: operationResult.inputTokens,
              outputTokens: operationResult.outputTokens,
              responseBytes: observation.responseBytes,
              toolCalls: observation.toolCalls,
              costUsd: observation.costUsd,
              status: 'accepted',
              stopReason: null,
            });
            if (scoringEnabled) {
              const scored = scoreStructuredBenchAnswer(
                task,
                operationResult.answer,
                targetToolsByServer.get(task.serverId)!,
                input.expectedByTaskId?.get(task.id),
              );
              const { expectedTools, ...redactedScore } = scored;
              scores.push({
                taskId: task.id,
                repeatIndex,
                ...redactedScore,
                ...(heldout ? {} : { expectedTools }),
              });
            }
          } catch (error) {
            if (operationResult !== undefined && operationUsage !== undefined) {
              const stopReason = error instanceof BenchOperationStoppedError
                ? error.reason
                : 'connection-failure';
              runs.push({
                taskId: task.id,
                repeatIndex,
                inputTokens: operationResult.inputTokens,
                outputTokens: operationResult.outputTokens,
                responseBytes: operationUsage.responseBytes,
                toolCalls: operationUsage.toolCalls,
                costUsd: operationUsage.costUsd,
                status: isCapStopReason(stopReason) ? 'over-cap' : 'stopped',
                stopReason,
              });
            }
            throw error;
          }
        }
      },
    },
  });

  return {
    schemaVersion: 1,
    kind: 'contract-bench-model-batch',
    model: benchModelSummary(model),
    batch,
    stopReason: batch.stopped,
    runs,
    variance: modelVariance(runs),
    scores,
    scoreSummary: scoringEnabled
      ? {
          passed: scores.filter((score) => score.passed).length,
          failed: scores.filter((score) => !score.passed).length,
          scoreRate: scores.length === 0
            ? 0
            : scores.filter((score) => score.passed).length / scores.length,
        }
      : null,
    ...(input.heldout === undefined ? {} : { heldout: input.heldout }),
    redaction: 'credential-omitted',
    cancellation: 'cooperative-abort-signal',
  };
}

function selectCalibrationTasks(
  servers: readonly BenchServer[],
  tasks: readonly BenchTask[],
): BenchTask[] {
  const readonlyServers = new Set(
    servers
      .filter((server) => server.status === 'verified' && server.category === 'readonly')
      .map((server) => server.id),
  );
  const selected = tasks
    .filter((task) => task.riskLevel === 'safe' && readonlyServers.has(task.serverId))
    .slice(0, 10);
  if (selected.length !== 10) {
    throw new ValidationError(
      `Qwen calibration requires exactly 10 safe read-only tasks; found ${selected.length}`,
    );
  }
  return selected;
}

function selectEvaluationTasks(
  servers: readonly BenchServer[],
  tasks: readonly BenchTask[],
  budget: BatchBudget,
  model: BenchModelConfig,
): BenchTask[] {
  const safeServerIds = new Set(
    servers
      .filter((server) => (
        server.status === 'verified'
        && (server.safetyMode === 'mock' || server.safetyMode === 'sandbox')
      ))
      .map((server) => server.id),
  );
  const maximumTasks = Math.floor(
    Math.min(budget.maxRequests, model.calibration.maxRequests) / model.calibration.repeatCount,
  );
  const selected = tasks
    .filter((task) => task.riskLevel === 'safe' && safeServerIds.has(task.serverId))
    .slice(0, maximumTasks);
  if (selected.length === 0) {
    throw new ValidationError('Qwen evaluation requires at least one safe mock or sandbox task within the request cap');
  }
  return selected;
}

function priorEvaluationTaskIds(
  servers: readonly BenchServer[],
  tasks: readonly BenchTask[],
): readonly string[] {
  const safeServerIds = new Set(
    servers
      .filter((server) => (
        server.status === 'verified'
        && (server.safetyMode === 'mock' || server.safetyMode === 'sandbox')
      ))
      .map((server) => server.id),
  );
  return tasks
    .filter((task) => task.riskLevel === 'safe' && safeServerIds.has(task.serverId))
    .slice(0, 10)
    .map((task) => task.id);
}

async function loadVerifiedEvidenceToolMappings(
  catalogDirectory: string,
  servers: readonly BenchServer[],
  tasks: readonly BenchTask[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const selectedServerIds = new Set(tasks.map((task) => task.serverId));
  const mappings = new Map<string, readonly string[]>();
  for (const server of servers) {
    if (server.status !== 'verified' || !selectedServerIds.has(server.id)) continue;
    const evidencePath = resolve(catalogDirectory, server.evidencePath!);
    let evidence: z.output<typeof BenchDiscoveryEvidenceSchema>;
    try {
      evidence = BenchDiscoveryEvidenceSchema.parse(
        await readJson(evidencePath, 'benchmark discovery evidence'),
      );
    } catch (error) {
      throw new ValidationError(
        `Cannot load verified target tool mapping for ${JSON.stringify(server.id)}: ${errorMessage(error)}`,
      );
    }
    mappings.set(
      server.id,
      evidence.tools.map((tool) => tool.name).sort((left, right) => left.localeCompare(right, 'en')),
    );
  }
  return mappings;
}

/**
 * Backend entry point for a controlled model calibration. The caller supplies
 * the model I/O operation; the runner supplies budgets, cooperative abort, task
 * selection, redaction, and symlink-safe artifact persistence.
 */
export async function runBenchModel(
  catalogDirectory: string,
  options: RunBenchModelOptions,
): Promise<BenchModelBatchResult> {
  validateBenchModelRunOptions(options);
  const loaded = await loadBench(catalogDirectory, options);
  const budget = loaded.budgets.find((candidate) => candidate.id === options.batch);
  if (budget === undefined) {
    throw new ValidationError(`Unknown benchmark batch ${JSON.stringify(options.batch)}`);
  }
  const model = await loadBenchModelConfig(options.modelPath);
  validateHeldoutModelPreflight(budget, model);
  const heldoutSelection = isHeldoutBatch(budget.id)
    ? await (async () => {
      const { loadHeldoutSelection } = await import('./bench-heldout.js');
      return loadHeldoutSelection(
        loaded.paths.taskDirectory,
        options.heldoutManifestPath!,
        options.heldoutPrivateManifestPath!,
        priorEvaluationTaskIds(loaded.servers, loaded.tasks),
      );
    })()
    : undefined;
  const selectedTasks = budget.id === 'calibration'
    ? selectCalibrationTasks(loaded.servers, loaded.tasks)
    : heldoutSelection?.tasks
      ?? selectEvaluationTasks(loaded.servers, loaded.tasks, budget, model);
  const targetToolsByServer = await loadVerifiedEvidenceToolMappings(
    loaded.paths.catalogDirectory,
    loaded.servers,
    selectedTasks,
  );
  const result = await executeBenchModelBatch({
    servers: loaded.servers,
    tasks: selectedTasks,
    budget,
    model,
    environment: options.environment,
    operation: options.operation,
    targetToolsByServer,
    expectedByTaskId: heldoutSelection?.expectedByTaskId,
    heldout: heldoutSelection === undefined
      ? undefined
      : {
        taskSetSha256: heldoutSelection.taskSetSha256,
        privateManifestSha256: heldoutSelection.privateManifestSha256,
        taskCount: 30,
      },
  });
  const redacted = redactSensitiveData(result as unknown as JsonValue, {
    sensitiveFields: ['authorization', 'apiKey', 'apiKeyEnv', 'secret', 'token'],
  }) as unknown as BenchModelBatchResult;
  const outputDirectory = resolve(options.outputDirectory ?? 'artifacts/contract-bench');
  await writeArtifactFile(
    join(outputDirectory, `${budget.id}-model.json`),
    `${JSON.stringify(redacted, null, 2)}\n`,
    { overwrite: true, label: 'Benchmark model batch artifact' },
  );
  return redacted;
}

export async function verifyBench(
  catalogDirectory: string,
  options: Pick<RunBenchOptions, 'taskDirectory' | 'budgetPath'> = {},
): Promise<BenchVerificationResult> {
  const loaded = await loadBench(catalogDirectory, options);
  const verified = loaded.servers.filter((server) => server.status === 'verified');
  const distribution = validateTaskDistribution(loaded.tasks);
  return {
    schemaVersion: 1,
    kind: 'contract-bench-verification',
    catalog: {
      verified: verified.length,
      public: verified.filter((server) => server.origin === 'public').length,
      localMock: verified.filter((server) => server.origin === 'local-mock').length,
    },
    tasks: { total: loaded.tasks.length, ...distribution },
    budgets: {
      count: loaded.budgets.length,
      ids: loaded.budgets.map((budget) => budget.id).sort(),
    },
    safety: 'validated',
  };
}

export async function runBench(
  catalogDirectory: string,
  options: RunBenchOptions,
): Promise<BenchBatchResult> {
  const loaded = await loadBench(catalogDirectory, options);
  const budget = loaded.budgets.find((candidate) => candidate.id === options.batch);
  if (budget === undefined) {
    throw new ValidationError(`Unknown benchmark batch ${JSON.stringify(options.batch)}`);
  }
  const result = await executeBenchBatch({
    servers: loaded.servers,
    tasks: loaded.tasks,
    budget,
  });
  const redacted = redactSensitiveData(result as unknown as JsonValue, {
    sensitiveFields: ['authorization', 'apiKey', 'apiKeyEnv', 'secret', 'token'],
  }) as unknown as BenchBatchResult;
  const outputDirectory = resolve(options.outputDirectory ?? 'artifacts/contract-bench');
  await writeArtifactFile(join(outputDirectory, `${budget.id}.json`), `${JSON.stringify(redacted, null, 2)}\n`, {
    overwrite: true,
    label: 'Benchmark batch artifact',
  });
  return redacted;
}
