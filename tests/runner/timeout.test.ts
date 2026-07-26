import { expect, test } from 'vitest';
import { DeterministicModelAdapter, runTask, type ModelAdapter } from '@acl/task-runner';
import { task, tool } from './helpers.js';

test('returns a timeout result when planning exceeds the task deadline', async () => {
  const modelAdapter: ModelAdapter = {
    name: 'slow-provider',
    model: 'slow-model',
    configuration: {},
    async plan() {
      return new Promise(() => undefined);
    },
  };

  const result = await runTask(task({ timeout: 20 }), {
    tools: [tool()],
    modelAdapter,
    toolAdapter: { async callTool() { return {}; } },
  });

  expect(result).toMatchObject({ success: false, failureCategory: 'timeout', selectedTools: [] });
  expect(result.duration).toBeLessThan(500);
});

test('records a tool timeout and does not invoke calls after the deadline', async () => {
  const calls: string[] = [];
  const result = await runTask(task({ timeout: 20 }), {
    tools: [tool(), tool({ name: 'customer_search' })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': {
        toolCalls: [
          { tool: 'customer_get', arguments: {} },
          { tool: 'customer_search', arguments: {} },
        ],
      },
    }),
    toolAdapter: {
      async callTool(name) {
        calls.push(name);
        return new Promise(() => undefined);
      },
    },
  });

  expect(calls).toEqual(['customer_get']);
  expect(result.failureCategory).toBe('timeout');
  expect(result.toolResults[0]).toMatchObject({ tool: 'customer_get', error: 'Task timed out', reason: 'timeout' });
});
