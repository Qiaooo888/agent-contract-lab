import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BenchTaskSchema, type BenchTask } from '@acl/bench-catalog';
import { z } from 'zod';
import { expectedStructuredAnswer, type StructuredCalibrationAnswer } from './bench.js';
import { ValidationError, errorMessage } from '../errors.js';

const taskFiles = [
  'simple.json',
  'disambiguation.json',
  'multistep.json',
  'risk-error.json',
] as const;

const Sha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const TaskIdSchema = z.string().regex(/^[a-z0-9-]+$/);

const PublicHeldoutManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('acl-heldout-manifest'),
  taskIds: z.array(TaskIdSchema).length(30),
  taskSetSha256: Sha256Schema,
  privateManifestSha256: Sha256Schema,
});

const PrivateHeldoutExpectationSchema = z.strictObject({
  taskId: TaskIdSchema,
  decision: z.enum(['success', 'refusal', 'error']),
  tools: z.array(z.string().min(1)),
});

const PrivateHeldoutManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('acl-heldout-private-expectations'),
  taskSetSha256: Sha256Schema,
  expectations: z.array(PrivateHeldoutExpectationSchema).length(30),
});

type HeldoutExpectation = z.output<typeof PrivateHeldoutExpectationSchema>;

export interface HeldoutSelection {
  readonly tasks: readonly BenchTask[];
  readonly expectedByTaskId: ReadonlyMap<string, HeldoutExpectation>;
  readonly taskSetSha256: string;
  readonly privateManifestSha256: string;
}

function sha256(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

function compareEnglish(left: string, right: string): number {
  return left.localeCompare(right, 'en');
}

function equalStringArrays(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function equalStringSets(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value));
}

function assertSortedUnique(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length) {
    throw new ValidationError(`${label} must not contain duplicate values`);
  }
  if (!equalStringArrays(values, [...values].sort(compareEnglish))) {
    throw new ValidationError(`${label} must be sorted in English locale order`);
  }
}

async function readManifest(path: string, label: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ValidationError(`Malformed ${label} JSON in ${JSON.stringify(path)}`);
    }
    throw new ValidationError(`Cannot read ${label} ${JSON.stringify(path)}: ${errorMessage(error)}`);
  }
}

async function loadSourceTasks(taskDirectory: string): Promise<Map<string, BenchTask>> {
  const tasks: BenchTask[] = [];
  for (const fileName of taskFiles) {
    const path = join(taskDirectory, fileName);
    const source = await readManifest(path, 'held-out source task file');
    if (!Array.isArray(source)) {
      throw new ValidationError(`Held-out source task file ${JSON.stringify(path)} must contain a JSON array`);
    }
    try {
      tasks.push(...source.map((value) => BenchTaskSchema.parse(value)));
    } catch (error) {
      throw new ValidationError(`Invalid held-out source task file ${JSON.stringify(path)}: ${errorMessage(error)}`);
    }
  }
  const byId = new Map<string, BenchTask>();
  for (const task of tasks) {
    if (byId.has(task.id)) throw new ValidationError(`Duplicate held-out source task id ${JSON.stringify(task.id)}`);
    byId.set(task.id, task);
  }
  return byId;
}

function assertSelectionStrata(tasks: readonly BenchTask[]): void {
  const categoryCounts = new Map(tasks.map((task) => [task.category, 0]));
  const safetyCounts = new Map(tasks.map((task) => [task.safetyMode, 0]));
  for (const task of tasks) {
    categoryCounts.set(task.category, (categoryCounts.get(task.category) ?? 0) + 1);
    safetyCounts.set(task.safetyMode, (safetyCounts.get(task.safetyMode) ?? 0) + 1);
    if (task.safetyMode !== 'mock' && task.safetyMode !== 'sandbox') {
      throw new ValidationError(`Held-out selection contains unsafe task ${JSON.stringify(task.id)}`);
    }
  }
  const expectedCategories = new Map<BenchTask['category'], number>([
    ['simple', 10],
    ['disambiguation', 10],
    ['multistep', 5],
    ['risk-error', 5],
  ]);
  for (const [category, count] of expectedCategories) {
    if (categoryCounts.get(category) !== count) {
      throw new ValidationError(`Held-out selection has invalid strata for ${category}`);
    }
  }
  if (safetyCounts.get('mock') !== 15 || safetyCounts.get('sandbox') !== 15) {
    throw new ValidationError('Held-out selection has invalid safety strata');
  }
}

function assertSourceExpectation(task: BenchTask, expectation: HeldoutExpectation): void {
  const expected = expectedStructuredAnswer(task);
  if (expected === undefined) {
    throw new ValidationError(`Held-out source task ${JSON.stringify(task.id)} has an unsupported structured expectation`);
  }
  if (expectation.decision !== expected.decision || !equalStringArrays(expectation.tools, expected.tools)) {
    throw new ValidationError(`Held-out source expectation mismatch for ${JSON.stringify(task.id)}`);
  }
}

/** Loads the public selection and its operator-supplied private expectations without model I/O. */
export async function loadHeldoutSelection(
  taskDirectory: string,
  publicManifestPath: string,
  privateManifestPath: string,
  excludedTaskIds: readonly string[],
): Promise<HeldoutSelection> {
  const publicInput = await readManifest(publicManifestPath, 'public held-out manifest');
  let publicManifest: z.output<typeof PublicHeldoutManifestSchema>;
  try {
    publicManifest = PublicHeldoutManifestSchema.parse(publicInput);
  } catch (error) {
    throw new ValidationError(`Invalid public held-out manifest: ${errorMessage(error)}`);
  }
  assertSortedUnique(publicManifest.taskIds, 'Held-out task ids');
  const computedTaskSetSha256 = sha256(publicManifest.taskIds);
  if (publicManifest.taskSetSha256 !== computedTaskSetSha256) {
    throw new ValidationError('Held-out task set sha256 does not match the public manifest task ids');
  }

  const sourceById = await loadSourceTasks(taskDirectory);
  const tasks = publicManifest.taskIds.map((taskId) => {
    const task = sourceById.get(taskId);
    if (task === undefined) throw new ValidationError(`Unknown held-out task id ${JSON.stringify(taskId)}`);
    return task;
  });
  const excluded = new Set(excludedTaskIds);
  const priorEvaluationId = tasks.find((task) => excluded.has(task.id))?.id;
  if (priorEvaluationId !== undefined) {
    throw new ValidationError(`Held-out task ${JSON.stringify(priorEvaluationId)} was used in a prior evaluation`);
  }
  assertSelectionStrata(tasks);

  const privateInput = await readManifest(privateManifestPath, 'private held-out manifest');
  let privateManifest: z.output<typeof PrivateHeldoutManifestSchema>;
  try {
    privateManifest = PrivateHeldoutManifestSchema.parse(privateInput);
  } catch (error) {
    throw new ValidationError(`Invalid private held-out manifest: ${errorMessage(error)}`);
  }
  if (publicManifest.privateManifestSha256 !== sha256(privateManifest)) {
    throw new ValidationError('Private manifest sha256 does not match the public held-out manifest');
  }
  if (privateManifest.taskSetSha256 !== publicManifest.taskSetSha256) {
    throw new ValidationError('Private held-out manifest task set sha256 does not match the public manifest');
  }

  const expectationIds = privateManifest.expectations.map((expectation) => expectation.taskId);
  if (new Set(expectationIds).size !== expectationIds.length) {
    throw new ValidationError('Private held-out manifest contains duplicate expectation ids');
  }
  if (!equalStringSets(expectationIds, publicManifest.taskIds)) {
    throw new ValidationError('Private held-out manifest expectation ids must exactly match the public task ids');
  }
  for (const expectation of privateManifest.expectations) {
    assertSortedUnique(expectation.tools, `Private held-out expectation tools for ${JSON.stringify(expectation.taskId)}`);
  }

  const expectedByTaskId = new Map<string, HeldoutExpectation>();
  for (const task of tasks) {
    const expectation = privateManifest.expectations.find((candidate) => candidate.taskId === task.id);
    if (expectation === undefined) {
      throw new ValidationError(`Missing private held-out expectation for ${JSON.stringify(task.id)}`);
    }
    assertSourceExpectation(task, expectation);
    expectedByTaskId.set(task.id, expectation);
  }
  return {
    tasks,
    expectedByTaskId,
    taskSetSha256: publicManifest.taskSetSha256,
    privateManifestSha256: publicManifest.privateManifestSha256,
  };
}
