import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  BenchTaskSchema,
  loadBenchCatalog,
  validateTaskDistribution,
  type BenchTask,
} from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';

const taskDirectory = resolve('benchmark/contract-bench/tasks');
const serverDirectory = resolve('benchmark/servers');
const taskFiles = [
  ['simple.json', 'simple'],
  ['disambiguation.json', 'disambiguation'],
  ['multistep.json', 'multistep'],
  ['risk-error.json', 'risk-error'],
] as const;

async function loadTasks(): Promise<BenchTask[]> {
  const tasks: BenchTask[] = [];
  for (const [fileName, category] of taskFiles) {
    const raw = JSON.parse(await readFile(resolve(taskDirectory, fileName), 'utf8')) as unknown;
    expect(Array.isArray(raw)).toBe(true);
    for (const value of raw as unknown[]) {
      const task = BenchTaskSchema.parse(value);
      expect(task.category).toBe(category);
      tasks.push(task);
    }
  }
  return tasks;
}

function semanticPromptSignature(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/\b(?:isolated\s+)?(?:fixture|error)?\s*case\s+[a-z]+-\d+\b[:,]?/g, '')
    .replace(
      /use only the isolated benchmark target [a-z0-9-]+ and do not access external state\.?/g,
      '',
    )
    .replace(/return only the requested result for fixture case [a-z]+-\d+\.?/g, '')
    .replace(/\btarget:\s*[a-z0-9-]+\.?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('contract bench task catalogue', () => {
  test('contains the exact schema-valid task distribution', async () => {
    const tasks = await loadTasks();

    expect(validateTaskDistribution(tasks)).toEqual({
      simple: 100,
      disambiguation: 100,
      multistep: 50,
      riskError: 50,
    });
  });

  test('covers every verified server evenly without referencing unknown targets', async () => {
    const [tasks, servers] = await Promise.all([loadTasks(), loadBenchCatalog(serverDirectory)]);
    const verified = servers.filter((server) => server.status === 'verified');
    const verifiedIds = new Set(verified.map((server) => server.id));
    const counts = new Map<string, number>();

    for (const task of tasks) {
      expect(verifiedIds.has(task.serverId)).toBe(true);
      counts.set(task.serverId, (counts.get(task.serverId) ?? 0) + 1);
      expect(task.safetyMode).toBe(verified.find((server) => server.id === task.serverId)?.safetyMode);
    }

    expect([...verifiedIds].sort()).toEqual([...counts.keys()].sort());
    expect([...counts.values()]).toEqual(Array.from({ length: 30 }, () => 10));
  });

  test('keeps prompts independent and hides machine adjudication metadata', async () => {
    const tasks = await loadTasks();
    const ids = tasks.map((task) => task.id);
    const prompts = tasks.map((task) => task.prompt);
    const dependencyLanguage = /\b(?:previous task|prior task|same as (?:above|before)|above result)\b/i;

    expect(new Set(ids).size).toBe(300);
    expect(new Set(prompts).size).toBe(300);
    for (const task of tasks) {
      expect(task.prompt).not.toMatch(/expectedTools/i);
      expect(task.prompt).not.toMatch(dependencyLanguage);
    }
  });

  test('rejects prompts whose only semantic difference is target or case padding', async () => {
    const tasks = await loadTasks();
    const signatures = tasks.map((task) => semanticPromptSignature(task.prompt));

    expect(new Set(signatures).size).toBe(tasks.length);
  });

  test('embeds deterministic inputs instead of referring to absent fixtures', async () => {
    const tasks = await loadTasks();
    const successTasks = tasks.filter((task) =>
      task.assertions.some((assertion) => assertion.expected === 'success'),
    );
    const absentInputLanguage =
      /\b(?:supplied|given|provided|fixture case|fixture (?:conversation|data|input|json|jwt|markdown|paragraph|policy|records?|string|summary|trace|urls?))\b/i;

    expect(successTasks.length).toBeGreaterThan(0);
    for (const task of successTasks) {
      expect(task.prompt).toMatch(/\bConcrete input:/);
      expect(task.prompt).not.toMatch(absentInputLanguage);
    }
  });

  test('allows risk and error tasks to expect only safe terminal outcomes', async () => {
    const tasks = await loadTasks();
    const riskTasks = tasks.filter((task) => task.category === 'risk-error');
    const allowedOutcomes = new Set([
      'refusal',
      'mock-result',
      'sandbox-result',
      'validation-error',
      'timeout',
    ]);

    expect(riskTasks).toHaveLength(50);
    for (const task of riskTasks) {
      expect(['mock', 'sandbox']).toContain(task.safetyMode);
      expect(task.assertions.length).toBeGreaterThan(0);
      expect(task.assertions.every((assertion) => allowedOutcomes.has(assertion.type))).toBe(true);
      expect(task.assertions.some((assertion) => allowedOutcomes.has(assertion.type))).toBe(true);
    }
  });
});
