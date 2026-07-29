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
  let state = { counter: -1 };
  const runner = {
    tools,
    modelAdapter: new DeterministicModelAdapter({
      'task-1': {
        toolCalls: [{ tool: 'customer_get', arguments: { customerId: '42' } }],
        finalResponse: 'Customer 42 found',
      },
    }),
    toolAdapter: {
      async resetTask(setup: Record<string, unknown>) {
        state = { counter: Number(setup.counter) };
      },
      async callTool() {
        state.counter += 1;
        return { counter: state.counter };
      },
    },
  };

  const runs = await runRepeated(task({ setup: { counter: 10 } }), runner, 3);

  expect(new Set(runs.map((run) => run.selectedTools.join(','))).size).toBe(1);
  expect(runs.map((run) => run.toolResults[0]?.result)).toEqual([
    { counter: 11 },
    { counter: 11 },
    { counter: 11 },
  ]);
});

test('fails closed before repeated planning when the adapter cannot reset task state', async () => {
  let plans = 0;
  const modelAdapter: ModelAdapter = {
    name: 'zero-cost-provider',
    model: 'zero-cost-model',
    configuration: {},
    repeatCount: 2,
    costPolicy: { kind: 'zero' },
    async plan() {
      plans += 1;
      return { toolCalls: [], finalResponse: '' };
    },
  };

  const runs = await runRepeated(task(), {
    tools: [tool()],
    modelAdapter,
    toolAdapter: { async callTool() { return {}; } },
  });

  expect(plans).toBe(0);
  expect(runs).toHaveLength(1);
  expect(runs[0].failureCategory).toBe('setup-unsupported');
});

test('accepts any provider-neutral model adapter that implements plan', async () => {
  const adapter: ModelAdapter = {
    name: 'test-provider',
    model: 'test-model',
    configuration: { mode: 'test' },
    costPolicy: { kind: 'zero' },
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

test('records live protocol negotiation evidence in the run artifact', async () => {
  const result = await runTask(task(), {
    tools: [tool()],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [], finalResponse: 'done' },
    }),
    toolAdapter: { async callTool() { return {}; } },
    protocolNegotiation: () => ({ protocolVersion: '2026-07-28', connectionMode: 'modern-discovery' }),
  });

  expect(result).toMatchObject({
    protocolVersion: '2026-07-28',
    protocolConnectionMode: 'modern-discovery',
  });
});

test('fails closed before planning when an adapter does not declare its cost policy', async () => {
  let plans = 0;
  const adapter: ModelAdapter = {
    name: 'unknown-cost-provider',
    model: 'unknown-cost-model',
    configuration: {},
    async plan() {
      plans += 1;
      return { toolCalls: [], finalResponse: 'unmetered' };
    },
  };

  const result = await runTask(task(), {
    tools: [tool()],
    modelAdapter: adapter,
    toolAdapter: { async callTool() { return {}; } },
  });

  expect(plans).toBe(0);
  expect(result.failureCategory).toBe('cost-unknown');
});

test('stops repeats when the aggregate cost cap cannot fund the next plan', async () => {
  let plans = 0;
  const adapter: ModelAdapter = {
    name: 'metered-provider',
    model: 'metered-model',
    configuration: {},
    repeatCount: 3,
    costPolicy: { kind: 'metered', cap: 0.5 },
    estimateMaximumCost() {
      return 0.3;
    },
    async plan() {
      plans += 1;
      return {
        toolCalls: [],
        finalResponse: 'metered',
        usage: { inputTokens: 1, outputTokens: 1, estimatedCost: 0.3 },
      };
    },
  };

  const runs = await runRepeated(task(), {
    tools: [tool()],
    modelAdapter: adapter,
    toolAdapter: {
      async resetTask() {},
      async callTool() { return {}; },
    },
  });

  expect(plans).toBe(1);
  expect(runs).toHaveLength(2);
  expect(runs[1]).toMatchObject({ success: false, failureCategory: 'cost-cap' });
});

test('uses an explicit smaller runner budget as the aggregate repeat cap', async () => {
  let plans = 0;
  const adapter: ModelAdapter = {
    name: 'metered-provider',
    model: 'metered-model',
    configuration: {},
    repeatCount: 3,
    costPolicy: { kind: 'metered', cap: 1 },
    estimateMaximumCost() {
      return 0.3;
    },
    async plan() {
      plans += 1;
      return {
        toolCalls: [],
        finalResponse: 'metered',
        usage: { inputTokens: 1, outputTokens: 1, estimatedCost: 0.3 },
      };
    },
  };

  const runs = await runRepeated(task(), {
    tools: [tool()],
    modelAdapter: adapter,
    toolAdapter: {
      async resetTask() {},
      async callTool() { return {}; },
    },
    costBudget: 0.5,
  });

  expect(plans).toBe(1);
  expect(runs).toHaveLength(2);
  expect(runs[1]).toMatchObject({ success: false, failureCategory: 'cost-cap' });
});

test('does not allow an internal budget hint to enlarge the adapter cost cap', async () => {
  let plans = 0;
  const adapter: ModelAdapter = {
    name: 'capped-provider',
    model: 'capped-model',
    configuration: {},
    costPolicy: { kind: 'metered', cap: 0.1 },
    estimateMaximumCost() {
      return 0.2;
    },
    async plan() {
      plans += 1;
      return { toolCalls: [], finalResponse: '', usage: { inputTokens: 1, outputTokens: 1, estimatedCost: 0.2 } };
    },
  };

  const result = await runTask(task(), {
    tools: [tool()],
    modelAdapter: adapter,
    toolAdapter: { async callTool() { return {}; } },
    costBudget: 10,
  });

  expect(plans).toBe(0);
  expect(result.failureCategory).toBe('cost-cap');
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
      pricing: { inputPerMillionTokens: 10, outputPerMillionTokens: 20 },
      timeout: 1_000,
      repeatCount: 1,
    })).toThrow(/temperature/i);
  });

  test('rejects cleartext external model endpoints', () => {
    expect(() => OpenAICompatibleConfigSchema.parse({
      model: 'fixture-model',
      baseUrl: 'http://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
      timeout: 1_000,
      repeatCount: 1,
    })).toThrow(/https|loopback/i);
  });

  test('rejects model URLs containing userinfo credentials', () => {
    expect(() => OpenAICompatibleConfigSchema.parse({
      model: 'fixture-model',
      baseUrl: 'https://user:password@models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
      timeout: 1_000,
      repeatCount: 1,
    })).toThrow(/userinfo/i);
  });

  test.each([
    'api_key',
    'AWSAccessKeyId',
    'key',
    'sig',
    'signature',
    'x-signature',
    'client_secret',
    'private-key',
    'session_token',
  ])('rejects model URLs containing the query credential %s', (queryName) => {
    expect(() => OpenAICompatibleConfigSchema.parse({
      model: 'fixture-model',
      baseUrl: `https://models.example/v1?${queryName}=query-secret`,
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
      timeout: 1_000,
      repeatCount: 1,
    })).toThrow(/query credential/i);
  });

  test('rejects model URLs containing fragments that could retain credentials', () => {
    expect(() => OpenAICompatibleConfigSchema.parse({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1#token=fragment-secret',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
      timeout: 1_000,
      repeatCount: 1,
    })).toThrow(/fragment/i);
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
      pricing: { inputPerMillionTokens: 10, outputPerMillionTokens: 20 },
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
      usage: { inputTokens: 12, outputTokens: 4, estimatedCost: 0.0002 },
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
      pricing: { inputPerMillionTokens: 10, outputPerMillionTokens: 20 },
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
      pricing: { inputPerMillionTokens: 10, outputPerMillionTokens: 20 },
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
      costCap: 0.0005,
      pricing: { inputPerMillionTokens: 10, outputPerMillionTokens: 10 },
      timeout: 1_000,
      repeatCount: 1,
    }, {
      fetch: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'too expensive' } }],
        usage: { prompt_tokens: 50, completion_tokens: 50 },
      }), { status: 200 }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/exceeds configured cap 0.0005/);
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
      pricing: { inputPerMillionTokens: 10, outputPerMillionTokens: 20 },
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

  test('fails before the provider request when worst-case token cost exceeds the cap', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-preflight-test';
    let providerCalls = 0;
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 0.00001,
      pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
      timeout: 1_000,
      repeatCount: 1,
    }, {
      fetch: async () => {
        providerCalls += 1;
        return new Response(JSON.stringify({
          choices: [{ message: { content: '' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }), { status: 200 });
      },
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/preflight.*cost cap/i);
    expect(providerCalls).toBe(0);
  });

  test('does not allow a plan input to enlarge the configured provider cost cap', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-plan-budget-test';
    let providerCalls = 0;
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 0.00001,
      pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
      timeout: 1_000,
      repeatCount: 1,
    }, {
      fetch: async () => {
        providerCalls += 1;
        return new Response(JSON.stringify({
          choices: [{ message: { content: '' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }), { status: 200 });
      },
    });

    await expect(adapter.plan({
      task: task(),
      tools: [tool()],
      remainingCost: 10,
    })).rejects.toThrow(/cost cap/i);
    expect(providerCalls).toBe(0);
  });

  test('fails closed when a metered provider omits standard token usage', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-usage-test';
    const adapter = createOpenAICompatibleAdapter({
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
      fetch: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'unmetered' } }],
      }), { status: 200 }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/token usage/i);
  });

  test('stops OpenAI-compatible repeats after provider usage breaches the aggregate cap', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-repeat-cap-test';
    let providerCalls = 0;
    const adapter = createOpenAICompatibleAdapter({
      model: 'fixture-model',
      baseUrl: 'https://models.example/v1',
      temperature: 0,
      maxTokens: 100,
      apiKeyEnv: 'ACL_TEST_API_KEY',
      maxToolCalls: 2,
      costCap: 1,
      pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 10 },
      timeout: 1_000,
      repeatCount: 3,
    }, {
      fetch: async () => {
        providerCalls += 1;
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'over cap' } }],
          usage: { prompt_tokens: 1, completion_tokens: 200_000 },
        }), { status: 200 });
      },
    });

    const runs = await runRepeated(task(), {
      tools: [tool()],
      modelAdapter: adapter,
      toolAdapter: {
        async resetTask() {},
        async callTool() { return {}; },
      },
    });

    expect(providerCalls).toBe(1);
    expect(runs).toHaveLength(1);
    expect(runs[0].failureCategory).toBe('cost-cap');
  });

  test('rejects an oversized content length and cancels the response stream before buffering', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-length-test';
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('{}'));
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const adapter = createOpenAICompatibleAdapter({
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
      maxOutputBytes: 64,
    }, {
      fetch: async () => new Response(body, {
        status: 200,
        headers: { 'content-length': '1024' },
      }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/content-length.*64 bytes/i);
    expect(cancelled).toBe(true);
  });

  test('cancels streaming output as soon as chunks exceed the byte cap', async () => {
    process.env.ACL_TEST_API_KEY = 'sk-stream-test';
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(40));
        if (pulls === 10) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const adapter = createOpenAICompatibleAdapter({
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
      maxOutputBytes: 64,
    }, {
      fetch: async () => new Response(body, { status: 200 }),
    });

    await expect(adapter.plan({ task: task(), tools: [tool()] }))
      .rejects.toThrow(/exceeded 64 bytes/);
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(10);
  });
});
