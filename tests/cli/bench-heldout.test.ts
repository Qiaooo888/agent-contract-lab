import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BenchTaskSchema, type BenchTask } from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';
import { expectedStructuredAnswer } from '../../apps/cli/src/commands/bench.js';
import { loadHeldoutSelection } from '../../apps/cli/src/commands/bench-heldout.js';
import { workspaceRoot } from './helpers.js';

const taskDirectory = resolve(workspaceRoot, 'benchmark/contract-bench/tasks');
const checkedInPublicPath = resolve(workspaceRoot, 'benchmark/contract-bench/heldout/public-manifest.json');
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
