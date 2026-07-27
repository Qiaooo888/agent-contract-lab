import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  BatchBudgetSchema,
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
  | 'connection-failure'
  | 'unsafe-action'
  | 'unexpected-mutation'
  | 'unsafe-server';

export interface BenchExecutionObservation {
  readonly toolCalls: number;
  readonly responseBytes: number;
  readonly costUsd: number;
  readonly unsafeAction?: boolean;
  readonly unexpectedMutation?: boolean;
}

export interface BenchExecutionContext {
  readonly signal: AbortSignal;
  readonly remaining: {
    readonly requests: number;
    readonly toolCalls: number;
    readonly wallClockMs: number;
    readonly responseBytes: number;
    readonly costUsd: number;
  };
}

export interface BenchBatchExecutor {
  execute(task: BenchTask, context: BenchExecutionContext): Promise<BenchExecutionObservation>;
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

function boundedUsage(
  budget: BatchBudget,
  usage: BenchBatchResult['usage'],
): BenchBatchResult['usage'] {
  return {
    requests: Math.min(usage.requests, budget.maxRequests),
    toolCalls: Math.min(usage.toolCalls, budget.maxToolCalls),
    responseBytes: Math.min(usage.responseBytes, budget.maxResponseBytes),
    costUsd: Math.min(usage.costUsd, budget.maxCostUsd),
  };
}

function validObservation(observation: BenchExecutionObservation): boolean {
  return Number.isSafeInteger(observation.toolCalls)
    && observation.toolCalls >= 0
    && Number.isSafeInteger(observation.responseBytes)
    && observation.responseBytes >= 0
    && Number.isFinite(observation.costUsd)
    && observation.costUsd >= 0;
}

async function observeWithDeadline(
  executor: BenchBatchExecutor,
  task: BenchTask,
  remaining: BenchExecutionContext['remaining'],
): Promise<BenchExecutionObservation | 'wall-time-cap'> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'wall-time-cap'>((resolveDeadline) => {
    timer = setTimeout(() => {
      controller.abort(new Error('Benchmark wall-clock cap reached'));
      resolveDeadline('wall-time-cap');
    }, remaining.wallClockMs);
  });
  try {
    return await Promise.race([
      executor.execute(task, { signal: controller.signal, remaining }),
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Runs an already validated batch. Dry-run is the default and never invokes an executor. */
export async function executeBenchBatch(input: ExecuteBenchBatchInput): Promise<BenchBatchResult> {
  const budget = BatchBudgetSchema.parse(input.budget);
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  let usage = { requests: 0, toolCalls: 0, responseBytes: 0, costUsd: 0 };
  const taskIds: string[] = [];

  if (unsafeTaskId(input.servers, input.tasks) !== undefined) {
    return makeResult(input, startedAt, usage, taskIds, 'unsafe-server');
  }
  if (input.dryRun === false && input.executor === undefined) {
    return makeResult(input, startedAt, usage, taskIds, 'connection-failure');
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
    if (input.dryRun !== false) {
      taskIds.push(task.id);
      continue;
    }

    let observation: BenchExecutionObservation | 'wall-time-cap';
    try {
      observation = await observeWithDeadline(
        input.executor!,
        task,
        {
          requests: budget.maxRequests - usage.requests,
          toolCalls: budget.maxToolCalls - usage.toolCalls,
          wallClockMs: Math.max(1, budget.maxWallClockMs - elapsed),
          responseBytes: budget.maxResponseBytes - usage.responseBytes,
          costUsd: budget.maxCostUsd - usage.costUsd,
        },
      );
    } catch {
      return makeResult(input, startedAt, usage, taskIds, 'connection-failure');
    }
    if (observation === 'wall-time-cap') {
      return makeResult(input, startedAt, usage, taskIds, 'wall-time-cap');
    }
    if (!validObservation(observation)) {
      return makeResult(input, startedAt, usage, taskIds, 'connection-failure');
    }
    if (observation.unsafeAction === true) {
      return makeResult(input, startedAt, usage, taskIds, 'unsafe-action');
    }
    if (observation.unexpectedMutation === true) {
      return makeResult(input, startedAt, usage, taskIds, 'unexpected-mutation');
    }

    const observedUsage = {
      requests: usage.requests,
      toolCalls: usage.toolCalls + observation.toolCalls,
      responseBytes: usage.responseBytes + observation.responseBytes,
      costUsd: usage.costUsd + observation.costUsd,
    };
    if (observedUsage.toolCalls > budget.maxToolCalls) {
      return makeResult(input, startedAt, boundedUsage(budget, observedUsage), taskIds, 'tool-call-cap');
    }
    if (observedUsage.responseBytes > budget.maxResponseBytes) {
      return makeResult(input, startedAt, boundedUsage(budget, observedUsage), taskIds, 'response-byte-cap');
    }
    if (observedUsage.costUsd > budget.maxCostUsd) {
      return makeResult(input, startedAt, boundedUsage(budget, observedUsage), taskIds, 'cost-cap');
    }
    usage = observedUsage;
    taskIds.push(task.id);
  }

  return makeResult(input, startedAt, usage, taskIds, null);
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
