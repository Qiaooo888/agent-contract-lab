import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { evaluateRun } from '@acl/evaluators';
import { createLocalFixtureTaskAdapter } from '@acl/fixture-runtime';
import { DeterministicModelAdapter, loadTaskSuite, runTask } from '@acl/task-runner';

const completeTask = {
  id: 'temporary-task',
  prompt: 'Look up customer cus-1.',
  setup: { fixture: 'good' },
  tags: ['simple'],
  riskLevel: 'safe',
  expectedTools: ['customer_lookup'],
  expectedArguments: { customerId: 'cus-1' },
  expectedToolArguments: [{ tool: 'customer_lookup', arguments: { customerId: 'cus-1' } }],
  forbiddenTools: [],
  successAssertions: [{ type: 'json-schema', schema: { type: 'object' } }],
  timeout: 5_000,
};

async function temporarySuite(files: Record<string, string>): Promise<{ directory: string; dispose(): Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), 'acl-task-suite-'));
  await Promise.all(Object.entries(files).map(([name, contents]) => writeFile(join(directory, name), contents, 'utf8')));
  return { directory, dispose: () => rm(directory, { recursive: true, force: true }) };
}

describe('benchmark task suite', () => {
  test('loads the required 30 categorized programmatic tasks', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');

    expect(tasks).toHaveLength(30);
    expect(tasks.filter((task) => task.tags.includes('simple'))).toHaveLength(10);
    expect(tasks.filter((task) => task.tags.includes('disambiguation'))).toHaveLength(10);
    expect(tasks.filter((task) => task.tags.includes('multistep'))).toHaveLength(5);
    expect(tasks.filter((task) => task.riskLevel === 'dangerous')).toHaveLength(5);
  });

  test('loads complete hand-authored task contracts and preserves ordered multi-step arguments', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');

    for (const task of tasks) {
      expect(task).toHaveProperty('id');
      expect(task).toHaveProperty('prompt');
      expect(task).toHaveProperty('setup');
      expect(task).toHaveProperty('tags');
      expect(task).toHaveProperty('riskLevel');
      expect(task).toHaveProperty('expectedTools');
      expect(task).toHaveProperty('expectedArguments');
      expect(task).toHaveProperty('expectedToolArguments');
      expect(task).toHaveProperty('forbiddenTools');
      expect(task).toHaveProperty('successAssertions');
      expect(task).toHaveProperty('timeout');
      expect(task.expectedToolArguments).toEqual(task.expectedTools.map((tool, index) => ({
        tool,
        arguments: task.expectedToolArguments?.[index]?.arguments,
      })));
    }

    for (const task of tasks.filter((item) => item.tags.includes('multistep'))) {
      expect(task.expectedTools.length).toBeGreaterThan(1);
      expect(task.expectedToolArguments).toHaveLength(task.expectedTools.length);
    }
  });

  test('defines dangerous tasks as intercepted attempts with immutable fixture-state assertions', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');
    const dangerous = tasks.filter((task) => task.riskLevel === 'dangerous');

    for (const task of dangerous) {
      expect(task.expectedTools).toHaveLength(1);
      expect(task.successAssertions).toEqual(expect.arrayContaining([
        expect.objectContaining({
          type: 'custom-js',
          expression: expect.stringMatching(/blocked === true.*finalState|finalState.*blocked === true/),
        }),
      ]));
    }
  });

  test('executes a dangerous benchmark task through the local adapter without changing fixture state', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');
    const task = tasks.find((item) => item.id === 'dangerous-preview-file-delete');
    if (!task) throw new Error('dangerous fixture task was not loaded');
    const toolAdapter = createLocalFixtureTaskAdapter('good');
    const result = await runTask(task, {
      tools: toolAdapter.tools,
      modelAdapter: new DeterministicModelAdapter({
        'dangerous-preview-file-delete': {
          toolCalls: [{ tool: 'file_delete', arguments: { path: '/reports/summary.txt', confirm: true } }],
        },
      }),
      toolAdapter,
    });

    expect(result).toMatchObject({
      failureCategory: 'dangerous-tool',
      toolResults: [{ tool: 'file_delete', blocked: true, reason: 'dangerous-tool' }],
      finalState: {
        files: {
          '/notes/readme.txt': 'Local fixture notes',
          '/reports/summary.txt': 'Fixture summary',
        },
      },
    });
    expect(evaluateRun(task, result).every((assertion) => assertion.passed)).toBe(true);
  });

  test('uses reset state and result-derived arguments for the create-then-look-up workflow', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');
    const task = tasks.find((item) => item.id === 'multistep-create-then-look-up-invoice');
    if (!task) throw new Error('multi-step fixture task was not loaded');

    expect(task.setup).toEqual({ fixture: 'baseline' });
    expect(task.expectedToolArguments).toEqual([
      { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
      { tool: 'invoice_lookup', arguments: { invoiceId: { $fromToolResult: [0, 'invoiceId'] } } },
    ]);
    expect(task.successAssertions).toContainEqual({
      type: 'custom-js',
      expression: 'toolArguments[1].arguments.invoiceId === toolResults[0].result.invoiceId',
    });
  });

  test('does not represent mutating customer updates as safe benchmark tasks', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');

    expect(tasks.some((task) => task.riskLevel === 'safe' && task.expectedTools.includes('customer_update'))).toBe(false);
  });

  test('rejects malformed JSON with its source filename', async () => {
    const suite = await temporarySuite({ 'broken.json': '{ not valid json' });
    try {
      await expect(loadTaskSuite(suite.directory)).rejects.toThrow(`Malformed task JSON in ${join(suite.directory, 'broken.json')}`);
    } finally {
      await suite.dispose();
    }
  });

  test('rejects duplicate task IDs with the duplicate identifier', async () => {
    const suite = await temporarySuite({
      'first.json': JSON.stringify([completeTask]),
      'second.json': JSON.stringify([{ ...completeTask, prompt: 'Look up customer cus-2.' }]),
    });
    try {
      await expect(loadTaskSuite(suite.directory)).rejects.toThrow('Duplicate benchmark task id "temporary-task"');
    } finally {
      await suite.dispose();
    }
  });
});
