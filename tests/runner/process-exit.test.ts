import { afterEach, expect, test } from 'vitest';
import {
  DeterministicModelAdapter,
  createOpenAICompatibleAdapter,
  runTask,
} from '@acl/task-runner';
import { task, tool } from './helpers.js';

afterEach(() => {
  delete process.env.ACL_TEST_API_KEY;
});

test('preserves abnormal tool-process diagnostics in a serializable failed run', async () => {
  const result = await runTask(task(), {
    tools: [tool()],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_get', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        throw new Error('MCP stdio server terminated abnormally with exit code 17: fixture exploded');
      },
    },
  });

  expect(result.failureCategory).toBe('tool-error');
  expect(result.toolResults[0]?.error).toContain('exit code 17: fixture exploded');
  expect(() => JSON.stringify(result)).not.toThrow();
});

test('redacts an API-key literal echoed by an OpenAI-compatible error response', async () => {
  process.env.ACL_TEST_API_KEY = 'sk-never-serialize';
  const modelAdapter = createOpenAICompatibleAdapter({
    model: 'fixture-model',
    baseUrl: 'https://models.example/v1',
    temperature: 0,
    maxTokens: 100,
    apiKeyEnv: 'ACL_TEST_API_KEY',
    maxToolCalls: 2,
    costCap: 1,
    pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
    timeout: 1_000,
    repeatCount: 1,
  }, {
    fetch: async () => new Response('authentication failed for sk-never-serialize', { status: 401 }),
  });

  const result = await runTask(task(), {
    tools: [tool()],
    modelAdapter,
    toolAdapter: { async callTool() { return {}; } },
  });
  const serialized = JSON.stringify(result);

  expect(serialized).not.toContain('sk-never-serialize');
  expect(serialized).toContain('[REDACTED]');
});
