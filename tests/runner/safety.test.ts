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

test('allows a dangerous call only for an explicitly enabled local fixture simulation', async () => {
  let callCount = 0;
  const result = await runTask(task({ riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {}, serverIdentifier: 'good-server' })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        callCount += 1;
        return { simulated: true };
      },
    },
    simulation: true,
  });

  expect(callCount).toBe(1);
  expect(result.toolResults[0]).toMatchObject({ blocked: false, result: { simulated: true } });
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
