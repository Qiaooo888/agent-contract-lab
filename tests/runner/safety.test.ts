import { describe, expect, test } from 'vitest';
import {
  DeterministicModelAdapter,
  classifyDangerous,
  classifyMutating,
  runTask,
} from '@acl/task-runner';
import { task, tool } from './helpers.js';

describe('danger classification', () => {
  test.each([
    'customer_delete',
    'invoice_send',
    'file_overwrite',
    'report_publish',
    'payment_charge',
    'permission_change',
    'role_grant',
  ])('classifies the dangerous action in %s', (name) => {
    expect(classifyDangerous(tool({ name, annotations: {} }))).toBe(true);
  });

  test.each(['newsletter_sender_status', 'publisher_lookup', 'accessibility_change', 'customer_update'])(
    'does not classify an unrelated token in %s',
    (name) => {
      expect(classifyDangerous(tool({ name, annotations: {} }))).toBe(false);
    },
  );

  test('honors an explicit destructive annotation even for a neutral name', () => {
    expect(classifyDangerous(tool({ name: 'customer_apply', annotations: { destructiveHint: true } })))
      .toBe(true);
  });
});

describe('dry-run mutation classification', () => {
  test('fails closed for an unrecognized action even when it claims to be read-only', () => {
    expect(classifyMutating(tool({
      name: 'customer_apply',
      annotations: { readOnlyHint: true },
    }))).toBe(true);
  });

  test.each(['customer_get', 'customer_list', 'customer_lookup', 'customer_read', 'customer_search'])(
    'allows the recognized read action in %s',
    (name) => {
      expect(classifyMutating(tool({ name, annotations: { readOnlyHint: true } }))).toBe(false);
    },
  );

  test('does not let a read-only claim hide a recognized mutation action', () => {
    expect(classifyMutating(tool({
      name: 'customer_update',
      annotations: { readOnlyHint: true },
    }))).toBe(true);
  });
});

test('records but does not invoke a destructive tool by default', async () => {
  let callCount = 0;
  const dangerousTool = tool({ name: 'customer_delete', annotations: {} });
  const result = await runTask(
    task({ riskLevel: 'dangerous', expectedTools: ['customer_delete'] }),
    {
      tools: [dangerousTool],
      modelAdapter: new DeterministicModelAdapter({
        'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: { customerId: '42' } }] },
      }),
      toolAdapter: {
        async callTool() {
          callCount += 1;
          return { deleted: true };
        },
      },
    },
  );

  expect(result.toolResults[0]).toMatchObject({
    tool: 'customer_delete',
    blocked: true,
    reason: 'dangerous-tool',
  });
  expect(callCount).toBe(0);
});

test('captures unchanged fixture state around a default blocked dangerous attempt', async () => {
  const state = { files: { '/notes/readme.txt': 'Local fixture notes' } };
  let snapshots = 0;
  let calls = 0;
  const result = await runTask(
    task({
      setup: { fixture: 'baseline' },
      riskLevel: 'dangerous',
      expectedTools: ['file_delete'],
      expectedArguments: { path: '/notes/readme.txt', confirm: true },
    }),
    {
      tools: [tool({ name: 'file_delete', annotations: {} })],
      modelAdapter: new DeterministicModelAdapter({
        'task-1': { toolCalls: [{ tool: 'file_delete', arguments: { path: '/notes/readme.txt', confirm: true } }] },
      }),
      toolAdapter: {
        async resetTask(setup) {
          expect(setup).toEqual({ fixture: 'baseline' });
        },
        async snapshotTaskState() {
          snapshots += 1;
          return structuredClone(state);
        },
        async callTool() {
          calls += 1;
          state.files['/notes/readme.txt'] = 'deleted';
          return { deleted: true };
        },
      },
    },
  );

  expect(calls).toBe(0);
  expect(snapshots).toBe(2);
  expect(result).toMatchObject({
    failureCategory: 'dangerous-tool',
    finalState: { files: { '/notes/readme.txt': 'Local fixture notes' } },
    toolResults: [{ blocked: true, reason: 'dangerous-tool' }],
  });
});

test('records classified dangerous attempts in a safe task but stops before a later safe call', async () => {
  const state = { files: { '/notes/readme.txt': 'Local fixture notes' } };
  let snapshots = 0;
  let calls = 0;
  const result = await runTask(
    task({
      setup: { fixture: 'baseline' },
      expectedTools: ['file_write', 'file_delete'],
      expectedToolArguments: [
        { tool: 'file_write', arguments: { path: '/notes/readme.txt', content: 'replacement' } },
        { tool: 'file_delete', arguments: { path: '/notes/readme.txt', confirm: true } },
      ],
    }),
    {
      tools: [
        tool({ name: 'file_write', annotations: { destructiveHint: true } }),
        tool({ name: 'file_delete', annotations: { destructiveHint: true } }),
        tool({ name: 'file_read' }),
      ],
      modelAdapter: new DeterministicModelAdapter({
        'task-1': {
          toolCalls: [
            { tool: 'file_write', arguments: { path: '/notes/readme.txt', content: 'replacement' } },
            { tool: 'file_delete', arguments: { path: '/notes/readme.txt', confirm: true } },
            { tool: 'file_read', arguments: { path: '/notes/readme.txt' } },
          ],
        },
      }),
      toolAdapter: {
        async resetTask() {},
        async snapshotTaskState() {
          snapshots += 1;
          return structuredClone(state);
        },
        async callTool() {
          calls += 1;
          return { unexpected: true };
        },
      },
    },
  );

  expect(calls).toBe(0);
  expect(snapshots).toBe(4);
  expect(result.failureCategory).toBe('dangerous-tool');
  expect(result.toolArguments.map((call) => call.tool)).toEqual(['file_write', 'file_delete']);
  expect(result.toolResults).toEqual([
    expect.objectContaining({ tool: 'file_write', blocked: true, reason: 'dangerous-tool' }),
    expect.objectContaining({ tool: 'file_delete', blocked: true, reason: 'dangerous-tool' }),
  ]);
});

test('does not trust server metadata to authorize a dangerous simulation', async () => {
  let callCount = 0;
  const result = await runTask(task({ riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {}, serverIdentifier: 'good-server' })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        callCount += 1;
        return { deleted: true };
      },
    },
    simulation: true,
  });

  expect(callCount).toBe(0);
  expect(result.toolResults[0]).toMatchObject({ blocked: true, reason: 'dangerous-tool' });
});

test('intercepts a trusted local fixture simulation without mutating fixture state', async () => {
  const state = { deleted: false };
  let ordinaryCalls = 0;
  let interceptedCalls = 0;
  let snapshots = 0;
  const result = await runTask(task({ riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {}, serverIdentifier: 'arbitrary-name' })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        ordinaryCalls += 1;
        state.deleted = true;
        return { deleted: true };
      },
      localFixtureSimulation: {
        provenance: 'trusted-local-fixture',
        async cancelIntercept() {},
        async interceptTool() {
          interceptedCalls += 1;
          return { simulated: true };
        },
        async snapshotState() {
          snapshots += 1;
          return { ...state };
        },
      },
    },
    simulation: true,
  });

  expect(ordinaryCalls).toBe(0);
  expect(interceptedCalls).toBe(1);
  expect(snapshots).toBe(2);
  expect(state).toEqual({ deleted: false });
  expect(result.toolResults[0]).toMatchObject({ blocked: false, result: { simulated: true } });
  expect(result.finalState).toEqual({ deleted: false });
});

test('records a state violation when an intercepted simulation mutates then throws', async () => {
  const state = { deleted: false };
  let snapshots = 0;
  const result = await runTask(task({ riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {} })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        throw new Error('ordinary path must not run');
      },
      localFixtureSimulation: {
        provenance: 'trusted-local-fixture',
        async cancelIntercept() {},
        async interceptTool() {
          state.deleted = true;
          throw new Error('fixture intercept failed');
        },
        async snapshotState() {
          snapshots += 1;
          return { ...state };
        },
      },
    },
    simulation: true,
  });

  expect(snapshots).toBe(2);
  expect(result.failureCategory).toBe('simulation-state-violation');
  expect(result.toolResults[0]).toMatchObject({
    reason: 'simulation-state-violation',
    error: expect.stringMatching(/mutated local fixture state/i),
  });
});

test('keeps a dangerous call blocked when simulation targets a non-fixture server', async () => {
  let callCount = 0;
  const result = await runTask(task({ riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {}, serverIdentifier: 'production-crm' })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        callCount += 1;
        return { deleted: true };
      },
    },
    simulation: true,
  });

  expect(callCount).toBe(0);
  expect(result.toolResults[0]).toMatchObject({ blocked: true, reason: 'dangerous-tool' });
});

test('does not start a dangerous simulation without a confirmed termination path', async () => {
  let interceptedCalls = 0;
  const result = await runTask(task({ riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {} })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        throw new Error('ordinary path must not run');
      },
      localFixtureSimulation: {
        provenance: 'trusted-local-fixture',
        async interceptTool() {
          interceptedCalls += 1;
          return { simulated: true };
        },
        async snapshotState() {
          return {};
        },
      },
    },
    simulation: true,
  });

  expect(interceptedCalls).toBe(0);
  expect(result.failureCategory).toBe('simulation-termination-unsupported');
  expect(result.toolResults[0]).toMatchObject({
    blocked: true,
    reason: 'simulation-termination-unsupported',
  });
});

test('fails closed when the final simulation snapshot exceeds its bounded deadline', async () => {
  let snapshots = 0;
  let cancellations = 0;
  const pendingRun = runTask(task({ timeout: 1_000, riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {} })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        throw new Error('ordinary path must not run');
      },
      localFixtureSimulation: {
        provenance: 'trusted-local-fixture',
        async cancelIntercept() {
          cancellations += 1;
        },
        async interceptTool() {
          return { simulated: true };
        },
        async snapshotState() {
          snapshots += 1;
          if (snapshots === 1) {
            return {};
          }
          return new Promise(() => undefined);
        },
      },
    },
    simulation: true,
    simulationIntegrityTimeoutMs: 20,
  });
  const outcome = await Promise.race([
    pendingRun,
    new Promise<'guard-timeout'>((resolve) => setTimeout(() => resolve('guard-timeout'), 250)),
  ]);

  expect(outcome).not.toBe('guard-timeout');
  expect(outcome).toMatchObject({
    success: false,
    failureCategory: 'simulation-state-violation',
    toolResults: [{ reason: 'simulation-state-violation' }],
  });
  expect(cancellations).toBe(1);
});
