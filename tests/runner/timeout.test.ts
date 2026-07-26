import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import {
  DeterministicModelAdapter,
  createOpenAICompatibleAdapter,
  runRepeated,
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
        async cancelIntercept() {},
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
        async cancelIntercept() {},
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

test('terminates a stubborn interception before the final snapshot and prevents mutation after return', async () => {
  const state = { deleted: false };
  let snapshots = 0;
  let cancellations = 0;
  let terminated = false;
  let mutationTimer: NodeJS.Timeout | undefined;
  const result = await runTask(task({ timeout: 20, riskLevel: 'dangerous' }), {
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
          if (mutationTimer) {
            clearTimeout(mutationTimer);
          }
          await Promise.resolve();
          terminated = true;
        },
        async interceptTool() {
          mutationTimer = setTimeout(() => {
            state.deleted = true;
          }, 40);
          return new Promise(() => undefined);
        },
        async snapshotState() {
          snapshots += 1;
          if (snapshots === 2) {
            expect(terminated).toBe(true);
          }
          return { ...state };
        },
      },
    },
    simulation: true,
  });

  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(cancellations).toBe(1);
  expect(snapshots).toBe(2);
  expect(state).toEqual({ deleted: false });
  expect(result.failureCategory).toBe('timeout');
  expect(result.toolResults[0]).toMatchObject({ reason: 'timeout' });
});

test('closes and retires a dangerous simulation when cancellation fails', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  await once(child, 'spawn');
  let observedExit = false;
  child.once('exit', () => {
    observedExit = true;
  });
  let plans = 0;
  let interceptedCalls = 0;
  let cancellations = 0;
  let closes = 0;
  let snapshots = 0;
  let finalSnapshotSawExit = false;
  const modelAdapter: ModelAdapter = {
    name: 'simulation-close-fallback-fixture',
    model: 'simulation-close-fallback-model',
    configuration: {},
    costPolicy: { kind: 'zero' },
    async plan() {
      plans += 1;
      return {
        toolCalls: [{ tool: 'customer_delete', arguments: {} }],
        finalResponse: '',
        usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0 },
      };
    },
  };

  try {
    const runs = await runRepeated(task({ timeout: 30, riskLevel: 'dangerous' }), {
      tools: [tool({ name: 'customer_delete', annotations: {} })],
      modelAdapter,
      toolAdapter: {
        async resetTask() {},
        async callTool() {
          throw new Error('ordinary path must not run');
        },
        localFixtureSimulation: {
          provenance: 'trusted-local-fixture',
          async cancelIntercept() {
            cancellations += 1;
            throw new Error('cooperative cancellation failed');
          },
          async close() {
            closes += 1;
            if (child.exitCode === null && child.signalCode === null) {
              child.kill();
              await once(child, 'exit');
            }
          },
          async interceptTool() {
            interceptedCalls += 1;
            return new Promise(() => undefined);
          },
          async snapshotState() {
            snapshots += 1;
            if (snapshots === 2) {
              finalSnapshotSawExit = observedExit;
            }
            return {};
          },
        },
      },
      simulation: true,
    }, 2);

    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ success: false, failureCategory: 'timeout' });
    expect(plans).toBe(1);
    expect(interceptedCalls).toBe(1);
    expect(cancellations).toBe(1);
    expect(closes).toBe(1);
    expect(snapshots).toBe(2);
    expect(finalSnapshotSawExit).toBe(true);
    expect(observedExit).toBe(true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
  }
});

test('retires a cancel-only simulation adapter when cancellation rejects', async () => {
  let plans = 0;
  let interceptedCalls = 0;
  let cancellations = 0;
  const modelAdapter: ModelAdapter = {
    name: 'simulation-cancel-failure-fixture',
    model: 'simulation-cancel-failure-model',
    configuration: {},
    costPolicy: { kind: 'zero' },
    async plan() {
      plans += 1;
      return {
        toolCalls: [{ tool: 'customer_delete', arguments: {} }],
        finalResponse: '',
        usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0 },
      };
    },
  };

  const runs = await runRepeated(task({ timeout: 20, riskLevel: 'dangerous' }), {
    tools: [tool({ name: 'customer_delete', annotations: {} })],
    modelAdapter,
    toolAdapter: {
      async resetTask() {},
      async callTool() {
        throw new Error('ordinary path must not run');
      },
      localFixtureSimulation: {
        provenance: 'trusted-local-fixture',
        async cancelIntercept() {
          cancellations += 1;
          throw new Error('cooperative cancellation failed');
        },
        async interceptTool() {
          interceptedCalls += 1;
          return new Promise(() => undefined);
        },
        async snapshotState() {
          return {};
        },
      },
    },
    simulation: true,
  }, 2);

  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ success: false, failureCategory: 'simulation-state-violation' });
  expect(plans).toBe(1);
  expect(interceptedCalls).toBe(1);
  expect(cancellations).toBe(1);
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

test('stops repeats before another model or tool cost after timeout closes the adapter', async () => {
  let plans = 0;
  let toolCalls = 0;
  let closes = 0;
  let resets = 0;
  const modelAdapter: ModelAdapter = {
    name: 'repeat-fixture',
    model: 'repeat-model',
    configuration: {},
    costPolicy: { kind: 'zero' },
    repeatCount: 3,
    async plan() {
      plans += 1;
      return {
        toolCalls: [{ tool: 'customer_get', arguments: {} }],
        finalResponse: '',
        usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0 },
      };
    },
  };
  const runs = await runRepeated(task({ timeout: 20 }), {
    tools: [tool()],
    modelAdapter,
    toolAdapter: {
      async resetTask() {
        resets += 1;
      },
      async callTool() {
        toolCalls += 1;
        return new Promise(() => undefined);
      },
      async close() {
        closes += 1;
      },
    },
  });

  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ success: false, failureCategory: 'timeout' });
  expect(plans).toBe(1);
  expect(toolCalls).toBe(1);
  expect(closes).toBe(1);
  expect(resets).toBe(1);
});
