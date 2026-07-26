import { describe, expect, test } from 'vitest';
import {
  DeterministicModelAdapter,
  classifyDangerous,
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
