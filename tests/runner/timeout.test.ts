import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import {
  DeterministicModelAdapter,
  createOpenAICompatibleAdapter,
  runTask,
  type ModelAdapter,
} from '@acl/task-runner';
import { task, tool } from './helpers.js';

test('returns a timeout result when planning exceeds the task deadline', async () => {
  const modelAdapter: ModelAdapter = {
    name: 'slow-provider',
    model: 'slow-model',
    configuration: {},
    costPolicy: { kind: 'zero' },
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
  let activeCallAborted = false;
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
      async callTool(name, _args, context?: { signal: AbortSignal }) {
        calls.push(name);
        return new Promise((_resolve, reject) => {
          context?.signal.addEventListener('abort', () => {
            activeCallAborted = true;
            reject(new Error('fixture operation terminated'));
          }, { once: true });
        });
      },
    },
  });

  expect(calls).toEqual(['customer_get']);
  expect(activeCallAborted).toBe(true);
  expect(result.failureCategory).toBe('timeout');
  expect(result.toolResults[0]).toMatchObject({ tool: 'customer_get', error: 'Task timed out', reason: 'timeout' });
});

test('does not start a simulated call when the deadline expires during its state check', async () => {
  let interceptedCalls = 0;
  const result = await runTask(task({ timeout: 5, riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {} })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        return {};
      },
      localFixtureSimulation: {
        provenance: 'trusted-local-fixture',
        async interceptTool() {
          interceptedCalls += 1;
          return { simulated: true };
        },
        async snapshotState() {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return {};
        },
      },
    },
    simulation: true,
  });

  expect(interceptedCalls).toBe(0);
  expect(result.failureCategory).toBe('timeout');
});

test('checks simulation state after an intercepted call times out', async () => {
  const state = { deleted: false };
  let snapshots = 0;
  const result = await runTask(task({ timeout: 20, riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {} })],
    modelAdapter: new DeterministicModelAdapter({
      'task-1': { toolCalls: [{ tool: 'customer_delete', arguments: {} }] },
    }),
    toolAdapter: {
      async callTool() {
        return {};
      },
      localFixtureSimulation: {
        provenance: 'trusted-local-fixture',
        async interceptTool(_name, _args, context) {
          state.deleted = true;
          return new Promise((_resolve, reject) => {
            context.signal.addEventListener('abort', () => reject(new Error('intercept terminated')), { once: true });
          });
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
  expect(result.toolResults[0]).toMatchObject({ reason: 'simulation-state-violation' });
});

test('aborts the active OpenAI-compatible request at the task deadline', async () => {
  process.env.ACL_TIMEOUT_API_KEY = 'sk-timeout-test';
  let providerAborted = false;
  const modelAdapter = createOpenAICompatibleAdapter({
    model: 'fixture-model',
    baseUrl: 'https://models.example/v1',
    temperature: 0,
    maxTokens: 10,
    apiKeyEnv: 'ACL_TIMEOUT_API_KEY',
    maxToolCalls: 1,
    costCap: 1,
    pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
    timeout: 1_000,
    repeatCount: 1,
  }, {
    fetch: async (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        providerAborted = true;
        reject(new Error('provider request aborted'));
      }, { once: true });
    }),
  });

  const result = await runTask(task({ timeout: 20 }), {
    tools: [tool()],
    modelAdapter,
    toolAdapter: { async callTool() { return {}; } },
  });

  delete process.env.ACL_TIMEOUT_API_KEY;
  expect(providerAborted).toBe(true);
  expect(result.failureCategory).toBe('timeout');
});

test('cancels an active OpenAI-compatible response stream at the task deadline', async () => {
  process.env.ACL_STREAM_TIMEOUT_KEY = 'sk-stream-timeout-test';
  let streamCancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => undefined);
    },
    cancel() {
      streamCancelled = true;
    },
  });
  const modelAdapter = createOpenAICompatibleAdapter({
    model: 'fixture-model',
    baseUrl: 'https://models.example/v1',
    temperature: 0,
    maxTokens: 10,
    apiKeyEnv: 'ACL_STREAM_TIMEOUT_KEY',
    maxToolCalls: 1,
    costCap: 1,
    pricing: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 },
    timeout: 1_000,
    repeatCount: 1,
  }, {
    fetch: async () => new Response(body, { status: 200 }),
  });

  const result = await runTask(task({ timeout: 20 }), {
    tools: [tool()],
    modelAdapter,
    toolAdapter: { async callTool() { return {}; } },
  });

  delete process.env.ACL_STREAM_TIMEOUT_KEY;
  expect(streamCancelled).toBe(true);
  expect(result.failureCategory).toBe('timeout');
});

test('closes a real child-backed adapter when its active call ignores AbortSignal', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  await once(child, 'spawn');
  let closeCalls = 0;
  let observedExit = false;
  child.once('exit', () => {
    observedExit = true;
  });

  try {
    const result = await runTask(task({ timeout: 30 }), {
      tools: [tool()],
      modelAdapter: new DeterministicModelAdapter({
        'task-1': { toolCalls: [{ tool: 'customer_get', arguments: {} }] },
      }),
      toolAdapter: {
        async callTool() {
          return new Promise(() => undefined);
        },
        async close() {
          closeCalls += 1;
          if (child.exitCode === null && child.signalCode === null) {
            child.kill();
            await once(child, 'exit');
          }
        },
      },
    });

    expect(result.failureCategory).toBe('timeout');
    expect(closeCalls).toBe(1);
    expect(observedExit).toBe(true);
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
  }
});
