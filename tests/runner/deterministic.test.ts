import { afterEach, describe, expect, test } from 'vitest';
import {
  DeterministicModelAdapter,
  OpenAICompatibleConfigSchema,
  createOpenAICompatibleAdapter,
  runRepeated,
  runTask,
  type ModelAdapter,
} from '@acl/task-runner';
import { task, tool } from './helpers.js';

afterEach(() => {
  delete process.env.ACL_TEST_API_KEY;
});

test('repeats deterministic plans without changing selected tools', async () => {
  const tools = [tool()];
  const runner = {
    tools,
    modelAdapter: new DeterministicModelAdapter({
      'task-1': {
        toolCalls: [{ tool: 'customer_get', arguments: { customerId: '42' } }],
        finalResponse: 'Customer 42 found',
      },
    }),
    toolAdapter: { async callTool() { return { customerId: '42' }; } },
  };

  const runs = await runRepeated(task(), runner, 3);

  expect(new Set(runs.map((run) => run.selectedTools.join(','))).size).toBe(1);
  expect(runs.map((run) => run.toolResults[0]?.result)).toEqual([
    { customerId: '42' },
    { customerId: '42' },
    { customerId: '42' },
  ]);
});

test('accepts any provider-neutral model adapter that implements plan', async () => {
  const adapter: ModelAdapter = {
    name: 'test-provider',
    model: 'test-model',
    configuration: { mode: 'test' },
    async plan() {
      return { toolCalls: [{ tool: 'customer_get', arguments: {} }], finalResponse: 'done' };
    },
  };

  const result = await runTask(task(), {
    tools: [tool()],
    modelAdapter: adapter,
    toolAdapter: { async callTool() { return { ok: true }; } },
  });

  expect(result).toMatchObject({ model: 'test-model', selectedTools: ['customer_get'], finalResponse: 'done' });
});

describe('OpenAI-compatible adapter', () => {
  test('validates all bounded execution configuration', () => {
    expect(() => OpenAICompatibleConfigSchema.parse({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 3,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      timeout: 1_000,
      repeatCount: 1,
    })).toThrow(/temperature/i);
  });

  test('plans from an OpenAI-compatible response without serializing the API key', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-runner-secret';
    let requestUrl = '';
    let requestBody: unknown;
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      timeout: 1_000,
      repeatCount: 1,
    }, {
      fetch: async (input, init) => {
        requestUrl = String(input);
        requestBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: 'Customer found',
              tool_calls: [{
                type: 'function',
                function: { name: 'customer_get', arguments: '{"customerId":"42"}' },
              }],
            },
          }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });

    const plan = await adapter.plan({ task: task(), tools: [tool()] });

    expect(requestUrl).toBe('https://models.example/v1/chat/completions');
    expect(requestBody).toMatchObject({ model: 'fixture-model', temperature: 0, max_tokens: 100 });
    expect(plan).toEqual({
      toolCalls: [{ tool: 'customer_get', arguments: { customerId: '42' } }],
      finalResponse: 'Customer found',
      usage: { inputTokens: 12, outputTokens: 4, estimatedCost: 0 },
    });
    expect(JSON.stringify(adapter)).not.toContain('sk-runner-secret');
    expect(JSON.stringify(adapter.configuration)).not.toContain('sk-runner-secret');
  });

  test('refuses to call the provider when its named API-key environment variable is unset', async () => {
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      timeout: 1_000,
      repeatCount: 1,
    }, {
      fetch: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'unexpected success' } }],
      }), { status: 200 }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/ACL_TEST_API_KEY/);
  });

  test('rejects a plan that exceeds the configured tool-call limit', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-limit-test';
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 1,
      costCap: 1,
      timeout: 1_000,
      repeatCount: 1,
    }, {
      fetch: async () => new Response(JSON.stringify({
        choices: [{ message: { content: '', tool_calls: [
          { function: { name: 'customer_get', arguments: '{}' } },
          { function: { name: 'customer_get', arguments: '{}' } },
        ] } }],
      }), { status: 200 }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/exceeding the limit of 1/);
  });

  test('rejects provider usage above the configured cost cap', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-cost-test';
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 0.5,
      timeout: 1_000,
      repeatCount: 1,
    }, {
      fetch: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'too expensive' } }],
        usage: { estimated_cost_usd: 0.75 },
      }), { status: 200 }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/exceeds configured cap 0.5/);
  });

  test('rejects a provider response above the configured byte limit', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-output-test';
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      timeout: 1_000,
      repeatCount: 1,
      maxOutputBytes: 64,
    }, {
      fetch: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'x'.repeat(128) } }],
      }), { status: 200 }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/exceeded 64 bytes/);
  });
});
