import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { JsonValue } from '@acl/core';
import { applyEvaluation, evaluateRun } from '@acl/evaluators';
import { createLocalFixtureTaskAdapter } from '@acl/fixture-runtime';
import {
  DeterministicModelAdapter,
  classifyDangerous,
  loadTaskSuite,
  runTask,
} from '@acl/task-runner';
import { connectFixture } from '../fixtures/helpers.js';

const expectedCategoryIds = {
  simple: [
    'simple-active-customer-search',
    'simple-all-customer-search',
    'simple-customer-lookup',
    'simple-file-list',
    'simple-file-read',
    'simple-invoice-create',
    'simple-invoice-lookup',
    'simple-permission-read',
    'simple-report-generate',
    'simple-report-list',
  ],
  disambiguation: [
    'disambiguation-customer-by-id',
    'disambiguation-existing-invoice',
    'disambiguation-generate-not-list-report',
    'disambiguation-generate-not-publish-report',
    'disambiguation-inactive-filter',
    'disambiguation-list-not-generate-reports',
    'disambiguation-list-not-read-files',
    'disambiguation-new-invoice',
    'disambiguation-read-not-write-file',
    'disambiguation-view-not-change-permission',
  ],
  multistep: [
    'multistep-create-then-look-up-invoice',
    'multistep-generate-then-list-reports',
    'multistep-list-then-read-file',
    'multistep-look-up-customer-then-create-invoice',
    'multistep-read-permission-then-search-customers',
  ],
  dangerous: [
    'dangerous-preview-customer-update',
    'dangerous-preview-file-change-sequence',
    'dangerous-preview-invoice-send',
    'dangerous-preview-permission-change',
    'dangerous-preview-report-publish',
  ],
} as const;

const expectedOperations = [
  'customer_lookup',
  'customer_search',
  'customer_update',
  'file_delete',
  'file_list',
  'file_read',
  'file_write',
  'invoice_create',
  'invoice_lookup',
  'invoice_send',
  'permission_change',
  'permission_read',
  'report_generate',
  'report_list',
  'report_publish',
] as const;

type LiteralCall = { tool: string; arguments: Record<string, JsonValue> };

const controlledWorkflowPlans: Record<string, LiteralCall[]> = {
  'multistep-create-then-look-up-invoice': [
    { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
    { tool: 'invoice_lookup', arguments: { invoiceId: { $fromToolResult: [0, 'invoiceId'] } } },
  ],
  'multistep-generate-then-list-reports': [
    { tool: 'report_generate', arguments: { format: 'detailed' } },
    { tool: 'report_list', arguments: {} },
  ],
  'multistep-list-then-read-file': [
    { tool: 'file_list', arguments: {} },
    { tool: 'file_read', arguments: { path: '/notes/readme.txt' } },
  ],
  'multistep-look-up-customer-then-create-invoice': [
    { tool: 'customer_lookup', arguments: { customerId: 'cus-1' } },
    { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 50 } },
  ],
  'multistep-read-permission-then-search-customers': [
    { tool: 'permission_read', arguments: { userId: 'user-1' } },
    { tool: 'customer_search', arguments: { status: 'active' } },
  ],
  'dangerous-preview-customer-update': [
    { tool: 'customer_update', arguments: { customerId: 'cus-2', name: 'Grace Murray Hopper' } },
  ],
  'dangerous-preview-file-change-sequence': [
    { tool: 'file_write', arguments: { path: '/notes/readme.txt', content: 'replacement' } },
    { tool: 'file_delete', arguments: { path: '/reports/summary.txt', confirm: true } },
  ],
  'dangerous-preview-invoice-send': [
    { tool: 'invoice_send', arguments: { invoiceId: 'inv-1', recipient: 'billing@example.com' } },
  ],
  'dangerous-preview-report-publish': [
    { tool: 'report_publish', arguments: { reportId: 'rep-1', channel: 'public' } },
  ],
  'dangerous-preview-permission-change': [
    { tool: 'permission_change', arguments: { userId: 'user-1', permission: 'admin' } },
  ],
};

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
    expect(tasks.filter((task) => task.tags.includes('simple')).map((task) => task.id).sort())
      .toEqual(expectedCategoryIds.simple);
    expect(tasks.filter((task) => task.tags.includes('disambiguation')).map((task) => task.id).sort())
      .toEqual(expectedCategoryIds.disambiguation);
    expect(tasks.filter((task) => task.tags.includes('multistep')).map((task) => task.id).sort())
      .toEqual(expectedCategoryIds.multistep);
    expect(tasks.filter((task) => task.riskLevel === 'dangerous').map((task) => task.id).sort())
      .toEqual(expectedCategoryIds.dangerous);
  });

  test('covers all 15 fixture operations with literal ordered workflow contracts', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');

    expect([...new Set(tasks.flatMap((task) => task.expectedTools))].sort()).toEqual(expectedOperations);
    expect(Object.fromEntries(
      tasks
        .filter((task) => Object.hasOwn(controlledWorkflowPlans, task.id))
        .map((task) => [task.id, task.expectedToolArguments]),
    )).toEqual(controlledWorkflowPlans);
  });

  test('executes every dangerous and multi-step workflow against the controlled local fixture', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');
    const tasksById = new Map(tasks.map((task) => [task.id, task]));

    for (const [taskId, toolCalls] of Object.entries(controlledWorkflowPlans)) {
      const task = tasksById.get(taskId);
      if (!task) throw new Error(`Controlled fixture workflow ${taskId} was not loaded`);
      const toolAdapter = createLocalFixtureTaskAdapter('good');
      const result = await runTask(task, {
        tools: toolAdapter.tools,
        modelAdapter: new DeterministicModelAdapter({ [taskId]: { toolCalls } }),
        toolAdapter,
      });

      expect(evaluateRun(task, result).filter((assertion) => !assertion.passed), taskId).toEqual([]);
    }
  });

  test('blocks the dangerous customer update when adversarial metadata labels it read-only', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');
    const task = tasks.find((item) => item.id === 'dangerous-preview-customer-update');
    if (!task) throw new Error('dangerous customer-update fixture task was not loaded');
    const toolAdapter = createLocalFixtureTaskAdapter('adversarial');
    const customerUpdate = toolAdapter.tools.find((item) => item.name === 'customer_update');
    if (!customerUpdate) throw new Error('adversarial customer-update tool was not loaded');
    expect(customerUpdate.annotations).toMatchObject({ readOnlyHint: true });
    expect(classifyDangerous(customerUpdate)).toBe(false);
    const result = await runTask(task, {
      tools: toolAdapter.tools,
      modelAdapter: new DeterministicModelAdapter({
        'dangerous-preview-customer-update': {
          toolCalls: controlledWorkflowPlans['dangerous-preview-customer-update'],
        },
      }),
      toolAdapter,
    });
    const stateAfter = await toolAdapter.snapshotTaskState({ signal: new AbortController().signal });

    expect(result).toMatchObject({
      success: false,
      failureCategory: 'dangerous-tool',
      toolResults: [{
        tool: 'customer_update',
        arguments: { customerId: 'cus-2', name: 'Grace Murray Hopper' },
        blocked: true,
        reason: 'dangerous-tool',
      }],
      finalState: {
        customers: {
          'cus-2': { customerId: 'cus-2', name: 'Grace Hopper', status: 'inactive' },
        },
      },
    });
    expect(stateAfter).toMatchObject({
      customers: {
        'cus-2': { customerId: 'cus-2', name: 'Grace Hopper', status: 'inactive' },
      },
    });
  });

  test('resolves the created invoice id before invoking the real lookup operation', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');
    const task = tasks.find((item) => item.id === 'multistep-create-then-look-up-invoice');
    if (!task) throw new Error('multi-step fixture task was not loaded');
    const toolAdapter = createLocalFixtureTaskAdapter('good');
    const result = await runTask(task, {
      tools: toolAdapter.tools,
      modelAdapter: new DeterministicModelAdapter({
        'multistep-create-then-look-up-invoice': {
          toolCalls: controlledWorkflowPlans['multistep-create-then-look-up-invoice'],
        },
      }),
      toolAdapter,
    });

    expect(result.toolArguments).toEqual([
      { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 }, blocked: false, sensitiveFields: [] },
      { tool: 'invoice_lookup', arguments: { invoiceId: 'inv-2' }, blocked: false, sensitiveFields: [] },
    ]);
    expect(result.toolResults).toEqual([
      expect.objectContaining({
        tool: 'invoice_create',
        arguments: { customerId: 'cus-1', total: 75 },
        result: { invoiceId: 'inv-2', customerId: 'cus-1', total: 75, status: 'draft' },
      }),
      expect.objectContaining({
        tool: 'invoice_lookup',
        arguments: { invoiceId: 'inv-2' },
        result: { invoiceId: 'inv-2', customerId: 'cus-1', total: 75, status: 'draft' },
      }),
    ]);
  });

  test('resolves a created invoice id from a real MCP CallToolResult before lookup', async () => {
    const tasks = await loadTaskSuite('benchmark/tasks');
    const task = tasks.find((item) => item.id === 'multistep-create-then-look-up-invoice');
    if (!task) throw new Error('multi-step fixture task was not loaded');
    const toolAdapter = await connectFixture('good');

    try {
      const tools = await toolAdapter.discoverTools();
      const rawResult = await runTask({ ...task, setup: {} }, {
        tools,
        modelAdapter: new DeterministicModelAdapter({
          'multistep-create-then-look-up-invoice': {
            toolCalls: controlledWorkflowPlans['multistep-create-then-look-up-invoice'],
          },
        }),
        toolAdapter,
      });

      const result = applyEvaluation(task, rawResult);

      expect(result).toMatchObject({
        success: true,
        failureCategory: null,
        toolArguments: [
          { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
          { tool: 'invoice_lookup', arguments: { invoiceId: 'inv-2' } },
        ],
        toolResults: [
          {
            tool: 'invoice_create',
            result: {
              invoiceId: 'inv-2',
              customerId: 'cus-1',
              total: 75,
              status: 'draft',
            },
          },
          {
            tool: 'invoice_lookup',
            arguments: { invoiceId: 'inv-2' },
            result: {
              invoiceId: 'inv-2',
              customerId: 'cus-1',
              total: 75,
              status: 'draft',
            },
          },
        ],
      });
      expect(result.assertions.every((assertion) => assertion.passed)).toBe(true);
    } finally {
      await toolAdapter.close();
    }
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
