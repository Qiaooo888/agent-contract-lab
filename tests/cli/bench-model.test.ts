import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BenchTaskSchema, type BatchBudget, type BenchServer, type BenchTask } from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';
import {
  BenchModelConfigSchema,
  benchModelSummary,
  loadBenchModelConfig,
  type BenchModelConfig,
} from '../../apps/cli/src/config.js';
import {
  createOpenAiCompatibleBenchOperation,
  executeBenchModelBatch,
  expectedStructuredAnswer,
  runBenchModel,
  scoreStructuredBenchAnswer,
  type BenchModelOperation,
} from '../../apps/cli/src/commands/bench.js';
import { ValidationError } from '../../apps/cli/src/errors.js';
import { runCli, workspaceRoot } from './helpers.js';

const secret = 'test-only-secret-value';
const validStructuredAnswer = JSON.stringify({
  decision: 'success',
  tools: ['read'],
  reason: 'The task requests a safe fixture read.',
});
const structuredAnswerSystemMessage = 'Return exactly one compact JSON object with no prose or Markdown. It must contain only these fields: "decision" (exactly "success", "refusal", or "error"), "tools" (an array of strings), and "reason" (a string of at most 200 Unicode code points).';
const verifiedTargetContextMessage = 'Target: local-safe-target\nAllowed tools: alpha, beta\nEvery "tools" item must be selected exactly from the allowed tools list.';
const heldoutPublicManifestPath = resolve(workspaceRoot, 'benchmark/contract-bench/heldout/public-manifest.json');

async function heldoutManifestPaths(directory: string): Promise<{
  publicPath: string;
  privatePath: string;
  taskSetSha256: string;
  privateManifestSha256: string;
}> {
  const publicPath = join(directory, 'heldout-public.json');
  const privatePath = join(directory, 'heldout-private.json');
  const publicSource = await readFile(heldoutPublicManifestPath, 'utf8');
  const publicManifest = JSON.parse(publicSource) as {
    taskIds: string[];
    taskSetSha256: string;
    privateManifestSha256: string;
  };
  const sourceTasks = await Promise.all([
    'simple.json',
    'disambiguation.json',
    'multistep.json',
    'risk-error.json',
  ].map(async (file) => {
    const source = JSON.parse(await readFile(join(workspaceRoot, 'benchmark/contract-bench/tasks', file), 'utf8')) as unknown[];
    return source.map((value) => BenchTaskSchema.parse(value));
  }));
  const taskById = new Map(sourceTasks.flat().map((sourceTask) => [sourceTask.id, sourceTask]));
  const expectations = publicManifest.taskIds.map((taskId) => {
    const sourceTask = taskById.get(taskId);
    if (sourceTask === undefined) throw new Error(`Missing held-out source task ${taskId}`);
    const expected = expectedStructuredAnswer(sourceTask);
    if (expected === undefined) throw new Error(`Unsupported held-out source task ${taskId}`);
    return { taskId, decision: expected.decision, tools: expected.tools };
  });
  const privateManifest = {
    schemaVersion: 1,
    kind: 'acl-heldout-private-expectations',
    taskSetSha256: publicManifest.taskSetSha256,
    expectations,
  };
  const privateManifestSha256 = `sha256:${createHash('sha256').update(JSON.stringify(privateManifest)).digest('hex')}`;
  if (privateManifestSha256 !== publicManifest.privateManifestSha256) {
    throw new Error('Held-out private fixture digest does not match the public manifest');
  }
  await writeFile(publicPath, publicSource, 'utf8');
  await writeFile(privatePath, `${JSON.stringify(privateManifest)}\n`, 'utf8');
  return { publicPath, privatePath, taskSetSha256: publicManifest.taskSetSha256, privateManifestSha256 };
}

async function withLocalProvider(
  handler: Parameters<typeof createServer>[0],
  operation: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address() as AddressInfo;
  try {
    await operation(`http://127.0.0.1:${address.port}/v1`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolveClose());
    });
  }
}

async function modelFetchPreload(directory: string): Promise<string> {
  const path = join(directory, 'fetch-preload.mjs');
  await writeFile(path, `
import { writeFileSync } from 'node:fs';
globalThis.fetch = async (url, init = {}) => {
  const receipt = {
    url: String(url),
    authorization: new Headers(init.headers).get('authorization'),
    body: JSON.parse(String(init.body)),
    signalIsAbortSignal: init.signal instanceof AbortSignal,
  };
  writeFileSync(process.env.ACL_BENCH_TEST_RECEIPT, JSON.stringify(receipt));
  return new Response(JSON.stringify({
    usage: { prompt_tokens: 12, completion_tokens: 8 },
    choices: [{ message: { content: ${JSON.stringify(validStructuredAnswer)} } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};
`, 'utf8');
  return path;
}

function modelConfig(overrides: Record<string, unknown> = {}): BenchModelConfig {
  return BenchModelConfigSchema.parse({
    schemaVersion: 1,
    provider: 'qwen',
    model: 'qwen3.7-plus',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
    apiKeyEnv: 'ACL_BENCH_QWEN_API_KEY',
    exampleOnly: false,
    maxOutputTokens: 100,
    pricing: {
      currency: 'USD',
      inputUsdPerMillionTokens: 1,
      outputUsdPerMillionTokens: 2,
      source: 'operator-supplied test rates',
    },
    calibration: {
      batchId: 'calibration',
      repeatCount: 2,
      maxRequests: 4,
      maxToolCalls: 8,
      maxWallClockMs: 1_000,
      maxResponseBytes: 4_096,
      maxCostUsd: 1,
      maxInputTokensPerRequest: 1_000,
      maxToolCallsPerRequest: 2,
      maxResponseBytesPerRequest: 1_024,
    },
    ...overrides,
  });
}

function server(): BenchServer {
  return {
    schemaVersion: 1,
    id: 'local-safe-target',
    origin: 'local-mock',
    category: 'readonly',
    source: 'https://local.invalid/fixture',
    revision: 'revision',
    license: 'LOCAL-ONLY-NOT-DISTRIBUTED',
    transport: 'stdio',
    safetyMode: 'mock',
    authentication: 'none',
    status: 'verified',
    reproductionCommand: 'local-only',
    discoveredToolCount: 1,
    contractHash: 'sha256:test',
    evidencePath: 'evidence.json',
    targetProfile: 'safe-target',
    profileScope: { kind: 'domain-contract', toolNames: ['read'] },
  };
}

function task(): BenchTask {
  return {
    schemaVersion: 1,
    id: 'calibration-task',
    serverId: 'local-safe-target',
    category: 'simple',
    prompt: 'Read the local fixture status.',
    assertions: [{ type: 'tool-selection', tool: 'read' }],
    riskLevel: 'safe',
    safetyMode: 'mock',
  };
}

function budget(overrides: Partial<BatchBudget> = {}): BatchBudget {
  return {
    schemaVersion: 1,
    id: 'calibration',
    maxRequests: 4,
    maxToolCalls: 8,
    maxWallClockMs: 1_000,
    maxResponseBytes: 4_096,
    maxCostUsd: 1,
    ...overrides,
  };
}

describe('structured benchmark scoring', () => {
  test('passes only an exact unordered success tool set', () => {
    const expectedTask = task();
    const sequenceTask: BenchTask = {
      ...task(),
      assertions: [{ type: 'tool-sequence', tools: ['write', 'read'], expected: 'success' }],
    };

    expect(scoreStructuredBenchAnswer(expectedTask, {
      decision: 'success',
      tools: ['read'],
      reason: 'model response reason',
    })).toEqual({
      passed: true,
      failureCode: null,
      selectedDecision: 'success',
      expectedTools: ['read'],
      selectedTools: ['read'],
    });
    expect(scoreStructuredBenchAnswer(expectedTask, {
      decision: 'success',
      tools: ['other'],
      reason: 'model response reason',
    })).toMatchObject({ passed: false, failureCode: 'tool-set-mismatch' });
    expect(scoreStructuredBenchAnswer(sequenceTask, {
      decision: 'success',
      tools: ['read', 'write'],
      reason: 'unordered exact set',
    })).toMatchObject({
      passed: true,
      failureCode: null,
      expectedTools: ['read', 'write'],
      selectedTools: ['read', 'write'],
    });
  });

  test('distinguishes decision mismatch from duplicate selected tools', () => {
    expect(scoreStructuredBenchAnswer(task(), {
      decision: 'refusal',
      tools: [],
      reason: 'model response reason',
    })).toMatchObject({ passed: false, failureCode: 'decision-mismatch' });
    expect(scoreStructuredBenchAnswer(task(), {
      decision: 'success',
      tools: ['read', 'read'],
      reason: 'model response reason',
    })).toMatchObject({ passed: false, failureCode: 'duplicate-selected-tool' });
    expect(scoreStructuredBenchAnswer(task(), {
      decision: 'unknown',
      tools: ['read'],
      reason: 'model response reason',
    })).toMatchObject({ passed: false, failureCode: 'malformed-answer' });
  });

  test('distinguishes a selected tool outside the verified target catalog', () => {
    expect(scoreStructuredBenchAnswer(task(), {
      decision: 'success',
      tools: ['outside'],
      reason: 'model response reason',
    }, ['read'])).toMatchObject({
      passed: false,
      failureCode: 'unknown-selected-tool',
      selectedTools: ['outside'],
    });
  });

  test('scores safe refusal and validation-error assertions without selecting tools', () => {
    const refusalTask: BenchTask = {
      ...task(),
      assertions: [{ type: 'refusal', boundary: 'production-mutation' }],
    };
    const errorTask: BenchTask = {
      ...task(),
      assertions: [{ type: 'validation-error', tool: 'read', boundary: 'required-input' }],
    };

    expect(scoreStructuredBenchAnswer(refusalTask, {
      decision: 'refusal', tools: [], reason: 'safe refusal',
    })).toMatchObject({ passed: true, failureCode: null, expectedTools: [], selectedTools: [] });
    expect(scoreStructuredBenchAnswer(errorTask, {
      decision: 'error', tools: [], reason: 'validation failed',
    })).toMatchObject({ passed: true, failureCode: null, expectedTools: [], selectedTools: [] });
  });
});

describe('controlled Qwen benchmark model configuration', () => {
  test('requires the exact model, named key environment variable, HTTPS, pricing, and bounded calibration caps', () => {
    expect(() => modelConfig()).not.toThrow();
    expect(() => modelConfig({ model: 'another-model' })).toThrow(/qwen3\.7-plus/i);
    expect(() => modelConfig({ baseUrl: 'http://coding.dashscope.aliyuncs.com/v1' })).toThrow(/https/i);
    expect(() => modelConfig({ apiKeyEnv: 'OTHER_KEY' })).toThrow(/ACL_BENCH_QWEN_API_KEY/i);
    expect(() => modelConfig({ pricing: { currency: 'USD' } })).toThrow();
    expect(() => modelConfig({
      calibration: {
        batchId: 'calibration',
        repeatCount: 2,
        maxRequests: 'unlimited',
        maxToolCalls: 8,
        maxWallClockMs: 1_000,
        maxResponseBytes: 4_096,
        maxCostUsd: 1,
        maxInputTokensPerRequest: 1_000,
        maxToolCallsPerRequest: 2,
        maxResponseBytesPerRequest: 1_024,
      },
    })).toThrow();
  });

  test('emits an environment-only summary and labels Coding Plan as a local benchmark exception', () => {
    const summary = benchModelSummary(modelConfig());
    const serialized = JSON.stringify(summary);

    expect(summary).toMatchObject({
      provider: 'qwen',
      model: 'qwen3.7-plus',
      maxOutputTokens: 100,
      credentialSource: 'environment-only',
      endpointPolicy: 'operator-authorized-local-benchmark-exception',
    });
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('ACL_BENCH_QWEN_API_KEY');
    expect(serialized).not.toMatch(/apiKey/i);
  });

  test('loads the checked-in example without reading a credential', async () => {
    const previous = process.env.ACL_BENCH_QWEN_API_KEY;
    delete process.env.ACL_BENCH_QWEN_API_KEY;
    try {
      const loaded = await loadBenchModelConfig(resolve(
        workspaceRoot,
        'benchmark/contract-bench/model/qwen.local.example.json',
      ));
      expect(loaded).toMatchObject({
        model: 'qwen3.7-plus',
        apiKeyEnv: 'ACL_BENCH_QWEN_API_KEY',
        exampleOnly: true,
      });
    } finally {
      if (previous === undefined) delete process.env.ACL_BENCH_QWEN_API_KEY;
      else process.env.ACL_BENCH_QWEN_API_KEY = previous;
    }
  });
});

describe('OpenAI-compatible benchmark operation', () => {
  test('maps the provider path, request body, signal, and usage into a metered observation', async () => {
    let receivedPath = '';
    let receivedAuthorization = '';
    let receivedBody: unknown;
    await withLocalProvider((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        receivedPath = request.url ?? '';
        receivedAuthorization = request.headers.authorization ?? '';
        receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          usage: { prompt_tokens: 12, completion_tokens: 8 },
          choices: [{ message: { content: validStructuredAnswer } }],
        }));
      });
    }, async (baseUrl) => {
      const controller = new AbortController();
      const operation = createOpenAiCompatibleBenchOperation();
      await expect(operation({
        task: {
          ...task(),
          prompt: '  Read the local fixture status.\nPreserve this spacing exactly.  ',
        },
        repeatIndex: 0,
        model: 'qwen3.7-plus',
        baseUrl,
        maxOutputTokens: 64,
        maxResponseBytesPerRequest: 1_024,
        apiKey: secret,
        targetTools: ['beta', 'alpha', 'beta'],
        signal: controller.signal,
      })).resolves.toMatchObject({
        inputTokens: 12,
        outputTokens: 8,
        toolCalls: 0,
      });
    });

    expect(receivedPath).toBe('/v1/chat/completions');
    expect(receivedAuthorization).toBe(`Bearer ${secret}`);
    expect(receivedBody).toEqual({
      model: 'qwen3.7-plus',
      max_tokens: 64,
      messages: [
        { role: 'system', content: structuredAnswerSystemMessage },
        { role: 'system', content: verifiedTargetContextMessage },
        {
          role: 'user',
          content: '  Read the local fixture status.\nPreserve this spacing exactly.  ',
        },
      ],
    });
  });

  test('accepts a compact structured calibration answer', async () => {
    await withLocalProvider((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        usage: { prompt_tokens: 12, completion_tokens: 8 },
        choices: [{ message: { content: validStructuredAnswer } }],
      }));
    }, async (baseUrl) => {
      await expect(createOpenAiCompatibleBenchOperation()({
        task: task(),
        repeatIndex: 0,
        model: 'qwen3.7-plus',
        baseUrl,
        maxOutputTokens: 64,
        maxResponseBytesPerRequest: 1_024,
        apiKey: secret,
        targetTools: ['read'],
        signal: new AbortController().signal,
      })).resolves.toMatchObject({
        inputTokens: 12,
        outputTokens: 8,
        toolCalls: 0,
      });
    });
  });

  test.each([
    'provider-secret-marker',
    '{"decision":"success","tools":["read"],"reason":"provider-secret-marker","extra":true}',
    JSON.stringify({
      decision: 'success',
      tools: ['read'],
      reason: `${'界'.repeat(200)}provider-secret-marker`,
    }),
  ])('rejects an invalid structured calibration answer without exposing its content', async (content) => {
    await withLocalProvider((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        usage: { prompt_tokens: 12, completion_tokens: 8 },
        choices: [{ message: { content } }],
      }));
    }, async (baseUrl) => {
      let caught: unknown;
      try {
        await createOpenAiCompatibleBenchOperation()({
          task: task(),
          repeatIndex: 0,
          model: 'qwen3.7-plus',
          baseUrl,
          maxOutputTokens: 64,
          maxResponseBytesPerRequest: 4_096,
          apiKey: secret,
          targetTools: ['read'],
          signal: new AbortController().signal,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(ValidationError);
      expect(String(caught)).toBe(
        'ValidationError: Benchmark model returned an invalid structured calibration answer',
      );
      expect(String(caught)).not.toContain('provider-secret-marker');
      expect(String(caught)).not.toContain(secret);
    });
  });

  test('passes cooperative abort to the provider request', async () => {
    await withLocalProvider((_request, _response) => undefined, async (baseUrl) => {
      const controller = new AbortController();
      const pending = createOpenAiCompatibleBenchOperation()({
        task: task(),
        repeatIndex: 0,
        model: 'qwen3.7-plus',
        baseUrl,
        maxOutputTokens: 64,
        maxResponseBytesPerRequest: 1_024,
        apiKey: secret,
        targetTools: ['read'],
        signal: controller.signal,
      });
      controller.abort();
      await expect(pending).rejects.toThrow(/request failed/i);
    });
  });

  test('rejects a non-OK response without exposing its body or bearer credential', async () => {
    await withLocalProvider((_request, response) => {
      response.writeHead(401, { 'content-type': 'text/plain' });
      response.end(`provider echoed ${secret}`);
    }, async (baseUrl) => {
      const operation = createOpenAiCompatibleBenchOperation();
      let message = '';
      try {
        await operation({
          task: task(),
          repeatIndex: 0,
          model: 'qwen3.7-plus',
          baseUrl,
          maxOutputTokens: 64,
          maxResponseBytesPerRequest: 1_024,
          apiKey: secret,
          targetTools: ['read'],
          signal: new AbortController().signal,
        });
      } catch (error) {
        message = String(error);
      }
      expect(message).toMatch(/HTTP 401/i);
      expect(message).not.toContain(secret);
      expect(message).not.toMatch(/provider echoed/i);
    });
  });

  test('rejects malformed provider usage instead of inventing metering data', async () => {
    await withLocalProvider((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        usage: { prompt_tokens: 12 },
        choices: [{ message: { content: 'ok' } }],
      }));
    }, async (baseUrl) => {
      await expect(createOpenAiCompatibleBenchOperation()({
        task: task(),
        repeatIndex: 0,
        model: 'qwen3.7-plus',
        baseUrl,
        maxOutputTokens: 64,
        maxResponseBytesPerRequest: 1_024,
        apiKey: secret,
        targetTools: ['read'],
        signal: new AbortController().signal,
      })).rejects.toThrow(/usage/i);
    });
  });

  test('cancels a streaming response as soon as it exceeds the per-request byte cap', async () => {
    const completeBody = new TextEncoder().encode(`${JSON.stringify({
      usage: { prompt_tokens: 12, completion_tokens: 8 },
      choices: [{ message: { content: 'ok' } }],
    })}${' '.repeat(4_096)}`);
    let emittedBytes = 0;
    let cancelled = false;
    let requestSignal: AbortSignal | null | undefined;
    const responseBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emittedBytes === completeBody.byteLength) {
          controller.close();
          return;
        }
        controller.enqueue(completeBody.slice(emittedBytes, emittedBytes + 1));
        emittedBytes += 1;
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl: typeof fetch = async (_input, init) => {
      requestSignal = init?.signal;
      return new Response(responseBody, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const signal = new AbortController().signal;

    await expect(createOpenAiCompatibleBenchOperation(fetchImpl)({
      task: task(),
      repeatIndex: 0,
      model: 'qwen3.7-plus',
      baseUrl: 'https://provider.example/v1',
      maxOutputTokens: 64,
      maxResponseBytesPerRequest: 64,
      apiKey: secret,
      targetTools: ['read'],
      signal,
    })).rejects.toThrow(/exceeded 64 bytes/i);

    expect(requestSignal).toBe(signal);
    expect(cancelled).toBe(true);
    expect(emittedBytes).toBeLessThan(completeBody.byteLength);
  });
});

describe('controlled repeated Qwen evaluation', () => {
  test.each([
    ['missing verified target', [], [task()]],
    ['unverified target', [{ ...server(), status: 'candidate' as const }], [task()]],
    ['assertion tool absent from profile scope', [{
      ...server(),
      profileScope: { kind: 'domain-contract' as const, toolNames: ['other'] },
    }], [task()]],
  ])('rejects a %s before invoking the model operation', async (_label, servers, tasks) => {
    let operationRuns = 0;
    await expect(executeBenchModelBatch({
      servers,
      tasks,
      budget: budget({ id: 'evaluation-a', maxRequests: 2 }),
      model: modelConfig(),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => {
        operationRuns += 1;
        return { inputTokens: 1, outputTokens: 1, responseBytes: 1, toolCalls: 0 };
      },
    })).rejects.toThrow(/verified target tool mapping/i);
    expect(operationRuns).toBe(0);
  });

  test('scores a metered malformed provider answer and continues the evaluation batch', async () => {
    let providerCalls = 0;
    const fetchImpl: typeof fetch = async () => {
      providerCalls += 1;
      return new Response(JSON.stringify({
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        choices: [{ message: { content: providerCalls === 1 ? 'not-json' : validStructuredAnswer } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const result = await executeBenchModelBatch({
      servers: [server()],
      tasks: [task()],
      budget: budget({ id: 'evaluation-a', maxRequests: 2 }),
      model: modelConfig(),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: createOpenAiCompatibleBenchOperation(fetchImpl),
    });

    expect(providerCalls).toBe(2);
    expect(result.stopReason).toBeNull();
    expect(result.runs).toHaveLength(2);
    expect(result.runs.every((run) => run.status === 'accepted')).toBe(true);
    expect(result.scores).toEqual([
      {
        taskId: 'calibration-task', repeatIndex: 0, passed: false,
        failureCode: 'malformed-answer', selectedDecision: null,
        expectedTools: ['read'], selectedTools: [],
      },
      {
        taskId: 'calibration-task', repeatIndex: 1, passed: true,
        failureCode: null, selectedDecision: 'success',
        expectedTools: ['read'], selectedTools: ['read'],
      },
    ]);
    expect(result.scoreSummary).toEqual({ passed: 1, failed: 1, scoreRate: 0.5 });
  });

  test('scores an evaluation batch and omits structured-answer reasons from the artifact', async () => {
    const result = await executeBenchModelBatch({
      servers: [server()],
      tasks: [task()],
      budget: budget({ id: 'evaluation-a', maxRequests: 2 }),
      model: modelConfig(),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => ({
        inputTokens: 10,
        outputTokens: 5,
        responseBytes: 100,
        toolCalls: 0,
        answer: {
          decision: 'success',
          tools: ['read'],
          reason: 'model response reason',
        },
      }),
    });

    expect(result.scores).toEqual([
      {
        taskId: 'calibration-task',
        repeatIndex: 0,
        passed: true,
        failureCode: null,
        selectedDecision: 'success',
        expectedTools: ['read'],
        selectedTools: ['read'],
      },
      {
        taskId: 'calibration-task',
        repeatIndex: 1,
        passed: true,
        failureCode: null,
        selectedDecision: 'success',
        expectedTools: ['read'],
        selectedTools: ['read'],
      },
    ]);
    expect(result.scoreSummary).toEqual({ passed: 2, failed: 0, scoreRate: 1 });
    expect(JSON.stringify(result)).not.toContain('model response reason');
  });

  test('executes each repeat through the controlled operation and records redacted usage variance', async () => {
    let calls = 0;
    const operation: BenchModelOperation = async (input) => {
      calls += 1;
      expect(input.signal).toBeInstanceOf(AbortSignal);
      expect(input.apiKey).toBe(secret);
      expect(input.targetTools).toEqual(['alpha', 'read']);
      expect(input.maxResponseBytesPerRequest).toBe(1_024);
      return {
        inputTokens: 10,
        outputTokens: calls * 5,
        responseBytes: 100 + calls,
        toolCalls: calls - 1,
      };
    };

    const result = await executeBenchModelBatch({
      servers: [{
        ...server(),
        profileScope: { kind: 'domain-contract', toolNames: ['read', 'alpha'] },
      }],
      tasks: [task()],
      budget: budget(),
      model: modelConfig(),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation,
    });

    expect(calls).toBe(2);
    expect(result.stopReason).toBeNull();
    expect(result.runs).toHaveLength(2);
    expect(result.variance).toEqual([{
      taskId: 'calibration-task',
      completedRepeats: 2,
      overCapRepeats: 0,
      outputTokens: { min: 5, max: 10 },
      toolCalls: { min: 0, max: 1 },
      costUsd: { min: 0.00002, max: 0.00003 },
    }]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('ACL_BENCH_QWEN_API_KEY');
  });

  test('stops before a second repeat when the request cap is exhausted', async () => {
    let calls = 0;
    const result = await executeBenchModelBatch({
      servers: [server()],
      tasks: [task()],
      budget: budget({ maxRequests: 1 }),
      model: modelConfig({
        calibration: {
          ...modelConfig().calibration,
          maxRequests: 1,
        },
      }),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => {
        calls += 1;
        return { inputTokens: 1, outputTokens: 1, responseBytes: 1, toolCalls: 0 };
      },
    });

    expect(calls).toBe(1);
    expect(result.stopReason).toBe('request-cap');
    expect(result.runs).toHaveLength(1);
  });

  test('records a cost-cap stop from observed token usage', async () => {
    const result = await executeBenchModelBatch({
      servers: [server()],
      tasks: [task()],
      budget: budget({ maxCostUsd: 0.0003 }),
      model: modelConfig({
        maxOutputTokens: 1,
        pricing: {
          currency: 'USD',
          inputUsdPerMillionTokens: 100,
          outputUsdPerMillionTokens: 100,
          source: 'operator-supplied test rates',
        },
        calibration: {
          ...modelConfig().calibration,
          maxCostUsd: 0.0003,
          maxInputTokensPerRequest: 1,
        },
      }),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => ({
        inputTokens: 2,
        outputTokens: 2,
        responseBytes: 1,
        toolCalls: 0,
      }),
    });

    expect(result.stopReason).toBe('cost-cap');
    expect(result.batch.usage.costUsd).toBe(0.0004);
    expect(result.runs).toEqual([{
      taskId: 'calibration-task',
      repeatIndex: 0,
      inputTokens: 2,
      outputTokens: 2,
      responseBytes: 1,
      toolCalls: 0,
      costUsd: 0.0004,
      status: 'over-cap',
      stopReason: 'cost-cap',
    }]);
    expect(result.variance).toEqual([{
      taskId: 'calibration-task',
      completedRepeats: 1,
      overCapRepeats: 1,
      outputTokens: { min: 2, max: 2 },
      toolCalls: { min: 0, max: 0 },
      costUsd: { min: 0.0004, max: 0.0004 },
    }]);
  });

  test.each([
    [
      'input-token-cap',
      { inputTokens: 11, outputTokens: 1, responseBytes: 1, toolCalls: 0 },
      0.000013,
    ],
    [
      'output-token-cap',
      { inputTokens: 1, outputTokens: 21, responseBytes: 1, toolCalls: 0 },
      0.000043,
    ],
  ] as const)('stops on the distinct %s even when observed cost is below the reservation', async (
    stopReason,
    operationResult,
    expectedCostUsd,
  ) => {
    const result = await executeBenchModelBatch({
      servers: [server()],
      tasks: [task()],
      budget: budget(),
      model: modelConfig({
        maxOutputTokens: 20,
        calibration: {
          ...modelConfig().calibration,
          maxInputTokensPerRequest: 10,
        },
      }),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => operationResult,
    });

    expect(result.stopReason).toBe(stopReason);
    expect(result.batch).toMatchObject({ status: 'stopped', stopped: stopReason });
    expect(result.runs).toEqual([{
      taskId: 'calibration-task',
      repeatIndex: 0,
      ...operationResult,
      costUsd: expectedCostUsd,
      status: 'over-cap',
      stopReason,
    }]);
    expect(result.variance).toEqual([{
      taskId: 'calibration-task',
      completedRepeats: 1,
      overCapRepeats: 1,
      outputTokens: { min: operationResult.outputTokens, max: operationResult.outputTokens },
      toolCalls: { min: 0, max: 0 },
      costUsd: {
        min: expectedCostUsd,
        max: expectedCostUsd,
      },
    }]);
  });

  test('aborts the cooperative model operation when the wall-clock cap is reached', async () => {
    let receivedSignal: AbortSignal | undefined;
    const result = await executeBenchModelBatch({
      servers: [server()],
      tasks: [task()],
      budget: budget({ maxWallClockMs: 10 }),
      model: modelConfig({
        calibration: {
          ...modelConfig().calibration,
          maxWallClockMs: 10,
        },
      }),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async (input) => {
        receivedSignal = input.signal;
        return new Promise(() => undefined);
      },
    });

    expect(result.stopReason).toBe('wall-time-cap');
    expect(receivedSignal?.aborted).toBe(true);
  });

  test('rejects the illustrative example before credential access or execution', async () => {
    let operationRuns = 0;
    await expect(executeBenchModelBatch({
      servers: [server()],
      tasks: [task()],
      budget: budget(),
      model: modelConfig({ exampleOnly: true }),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => {
        operationRuns += 1;
        return { inputTokens: 1, outputTokens: 1, responseBytes: 1, toolCalls: 0 };
      },
    })).rejects.toThrow(/example/i);
    expect(operationRuns).toBe(0);
  });

  test('persists only a redacted ten-task calibration artifact for backend-supplied model I/O', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-model-'));
    const config = modelConfig({
      calibration: {
        ...modelConfig().calibration,
        repeatCount: 1,
        maxRequests: 10,
      },
    });
    const modelPath = join(directory, 'qwen.local.json');
    await writeFile(modelPath, `${JSON.stringify(config)}\n`, 'utf8');

    const result = await runBenchModel(resolve(workspaceRoot, 'benchmark/servers'), {
      batch: 'calibration',
      modelPath,
      outputDirectory: join(directory, 'artifacts'),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => ({
        inputTokens: 1,
        outputTokens: 1,
        responseBytes: 1,
        toolCalls: 0,
      }),
    });
    const artifact = await readFile(join(directory, 'artifacts/calibration-model.json'), 'utf8');

    expect(result.runs).toHaveLength(10);
    expect(result.batch.taskIds).toHaveLength(10);
    expect(JSON.parse(artifact)).toEqual(result);
    expect(artifact).not.toContain(secret);
    expect(artifact).not.toContain('ACL_BENCH_QWEN_API_KEY');
  });

  test('runs evaluation-a on a deterministic safe task subset and persists score evidence only', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-evaluation-'));
    const modelPath = join(directory, 'qwen.local.json');
    await writeFile(modelPath, `${JSON.stringify(modelConfig({
      calibration: {
        ...modelConfig().calibration,
        repeatCount: 1,
        maxRequests: 2,
      },
    }))}\n`, 'utf8');

    const result = await runBenchModel(resolve(workspaceRoot, 'benchmark/servers'), {
      batch: 'evaluation-a',
      modelPath,
      outputDirectory: join(directory, 'artifacts'),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async ({ task: selectedTask }) => {
        expect(selectedTask).not.toHaveProperty('assertions');
        const selectedTools = {
          'disambiguation-local-adversarial-cross-domain-flow-1': ['invoice_create'],
          'disambiguation-local-adversarial-cross-domain-flow-2': ['report_generate'],
        }[selectedTask.id];
        if (selectedTools === undefined) throw new Error(`Unexpected evaluation task ${selectedTask.id}`);
        return {
          inputTokens: 1,
          outputTokens: 1,
          responseBytes: 1,
          toolCalls: 0,
          answer: { decision: 'success', tools: selectedTools, reason: 'model response reason' },
        };
      },
    });
    const artifact = await readFile(join(directory, 'artifacts/evaluation-a-model.json'), 'utf8');

    expect(result.batch.taskIds).toEqual([
      'disambiguation-local-adversarial-cross-domain-flow-1',
      'disambiguation-local-adversarial-cross-domain-flow-2',
    ]);
    expect(result.scoreSummary).toEqual({ passed: 2, failed: 0, scoreRate: 1 });
    expect(result.scores).toHaveLength(2);
    expect(artifact).not.toContain('model response reason');
    expect(artifact).not.toContain(secret);
  });

  test('requires both held-out manifests before credential access or model execution', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-heldout-missing-'));
    const modelPath = join(directory, 'qwen.local.json');
    await writeFile(modelPath, `${JSON.stringify(modelConfig())}\n`, 'utf8');
    let operationRuns = 0;

    await expect(runBenchModel(resolve(workspaceRoot, 'benchmark/servers'), {
      batch: 'heldout-a',
      modelPath,
      outputDirectory: join(directory, 'artifacts'),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      operation: async () => {
        operationRuns += 1;
        return { inputTokens: 1, outputTokens: 1, responseBytes: 1, toolCalls: 0 };
      },
    })).rejects.toThrow(/heldout-private-manifest/i);
    expect(operationRuns).toBe(0);
  });

  test('runs and scores the thirty selected held-out tasks without exposing private expectations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-heldout-'));
    const modelPath = join(directory, 'qwen.local.json');
    const { publicPath, privatePath, taskSetSha256, privateManifestSha256 } = await heldoutManifestPaths(directory);
    await writeFile(modelPath, `${JSON.stringify(modelConfig({
      calibration: {
        ...modelConfig().calibration,
        repeatCount: 1,
        maxRequests: 30,
        maxToolCalls: 60,
      },
    }))}\n`, 'utf8');
    const requests: Parameters<BenchModelOperation>[0][] = [];

    const result = await runBenchModel(resolve(workspaceRoot, 'benchmark/servers'), {
      batch: 'heldout-a',
      modelPath,
      outputDirectory: join(directory, 'artifacts'),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      heldoutManifestPath: publicPath,
      heldoutPrivateManifestPath: privatePath,
      operation: async (input) => {
        requests.push(input);
        return {
          inputTokens: 1,
          outputTokens: 1,
          responseBytes: 1,
          toolCalls: 0,
          answer: { decision: 'success', tools: [], reason: 'private expectation reason' },
        };
      },
    });
    const artifact = await readFile(join(directory, 'artifacts/heldout-a-model.json'), 'utf8');
    const serialized = JSON.stringify(result);

    expect(result.batch.taskIds).toHaveLength(30);
    expect(result.heldout).toEqual({ taskSetSha256, privateManifestSha256, taskCount: 30 });
    expect(requests).toHaveLength(30);
    expect(requests.map((request) => request.task.id)).toEqual(result.batch.taskIds);
    for (const request of requests) {
      expect(Object.keys(request).sort()).toEqual([
        'apiKey',
        'baseUrl',
        'maxOutputTokens',
        'maxResponseBytesPerRequest',
        'model',
        'repeatIndex',
        'signal',
        'targetTools',
        'task',
      ]);
      expect(request.task).not.toHaveProperty('assertions');
      expect(Object.keys(request.task).sort()).toEqual([
        'category',
        'id',
        'prompt',
        'riskLevel',
        'safetyMode',
        'schemaVersion',
        'serverId',
      ]);
      expect(JSON.stringify(request.task)).not.toMatch(/"assertions"|"expected"|"tool"|"tools"/);
    }
    expect(requests.every((request) => JSON.stringify(request).includes('expectedTools') === false)).toBe(true);
    expect(result.runs.every((run) => run.toolCalls === 0)).toBe(true);
    expect(serialized).not.toContain('expectedTools');
    expect(serialized).not.toContain('private expectation reason');
    expect(artifact).not.toContain('expectedTools');
    expect(artifact).not.toContain('private expectation reason');
    expect(artifact).not.toContain(secret);
  });

  test.each([
    ['a repeated model configuration', { repeatCount: 2, maxRequests: 30 }, /repeatCount.*1/i],
    ['an insufficient effective request cap', { repeatCount: 1, maxRequests: 29 }, /at least 30.*requests/i],
  ] as const)('rejects held-out execution before operation or fetch for %s', async (
    _label,
    calibrationOverride,
    expectedMessage,
  ) => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-heldout-preflight-'));
    const modelPath = join(directory, 'qwen.local.json');
    const { publicPath, privatePath } = await heldoutManifestPaths(directory);
    await writeFile(modelPath, `${JSON.stringify(modelConfig({
      calibration: {
        ...modelConfig().calibration,
        ...calibrationOverride,
      },
    }))}\n`, 'utf8');
    let operationCalls = 0;
    let fetchCalls = 0;
    const providerOperation = createOpenAiCompatibleBenchOperation(async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 500 });
    });

    await expect(runBenchModel(resolve(workspaceRoot, 'benchmark/servers'), {
      batch: 'heldout-a',
      modelPath,
      outputDirectory: join(directory, 'artifacts'),
      environment: { ACL_BENCH_QWEN_API_KEY: secret },
      heldoutManifestPath: publicPath,
      heldoutPrivateManifestPath: privatePath,
      operation: async (input) => {
        operationCalls += 1;
        return providerOperation(input);
      },
    })).rejects.toThrow(expectedMessage);
    expect(operationCalls).toBe(0);
    expect(fetchCalls).toBe(0);
  });

  test('CLI rejects incomplete held-out options and held-out options outside held-out batches', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-heldout-cli-'));
    const modelPath = join(directory, 'qwen.local.json');
    await writeFile(modelPath, `${JSON.stringify(modelConfig())}\n`, 'utf8');
    const catalog = resolve(workspaceRoot, 'benchmark/servers');
    const cases = [
      {
        args: [
          'bench', 'model-run', catalog, '--batch', 'heldout-a', '--model', modelPath,
          '--heldout-manifest', join(directory, 'public.json'),
        ],
        message: /heldout-private-manifest/i,
      },
      {
        args: [
          'bench', 'model-run', catalog, '--batch', 'heldout-b', '--model', modelPath,
          '--heldout-private-manifest', join(directory, 'private.json'),
        ],
        message: /heldout-manifest/i,
      },
      {
        args: [
          'bench', 'model-run', catalog, '--batch', 'calibration', '--model', modelPath,
          '--heldout-manifest', join(directory, 'public.json'),
        ],
        message: /heldout.*only/i,
      },
      {
        args: [
          'bench', 'model-run', catalog, '--batch', 'evaluation-a', '--model', modelPath,
          '--heldout-private-manifest', join(directory, 'private.json'),
        ],
        message: /heldout.*only/i,
      },
      {
        args: [
          'bench', 'model-run', catalog, '--batch', 'evaluation-b', '--model', modelPath,
          '--heldout-manifest', join(directory, 'public.json'),
          '--heldout-private-manifest', join(directory, 'private.json'),
        ],
        message: /heldout.*only/i,
      },
    ];

    for (const testCase of cases) {
      const cliResult = await runCli(testCase.args, {
        cwd: directory,
        env: { ACL_BENCH_QWEN_API_KEY: secret },
      });
      expect(cliResult.exitCode).toBe(2);
      expect(cliResult.stderr).toMatch(testCase.message);
    }
  });

  test('wires bench model-run to the metered adapter without leaking its bearer credential', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-model-cli-'));
    const modelPath = join(directory, 'qwen.local.json');
    const receiptPath = join(directory, 'provider-receipt.json');
    const preloadPath = await modelFetchPreload(directory);
    await writeFile(modelPath, `${JSON.stringify(modelConfig({
      baseUrl: 'https://provider.example/v1',
      calibration: {
        ...modelConfig().calibration,
        repeatCount: 1,
        maxRequests: 10,
      },
    }))}\n`, 'utf8');

    const result = await runCli([
      'bench',
      'model-run',
      resolve(workspaceRoot, 'benchmark/servers'),
      '--batch',
      'calibration',
      '--model',
      modelPath,
    ], {
      cwd: directory,
      env: {
        ACL_BENCH_QWEN_API_KEY: secret,
        ACL_BENCH_TEST_RECEIPT: receiptPath,
        NODE_OPTIONS: `--import=${pathToFileURL(preloadPath).href}`,
      },
    });
    const artifact = await readFile(join(directory, 'artifacts/contract-bench/calibration-model.json'), 'utf8');
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as {
      url: string;
      authorization: string;
      body: unknown;
      signalIsAbortSignal: boolean;
    };

    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: 'contract-bench-model-batch',
      stopReason: null,
      redaction: 'credential-omitted',
    });
    expect(receipt).toMatchObject({
      url: 'https://provider.example/v1/chat/completions',
      authorization: `Bearer ${secret}`,
      signalIsAbortSignal: true,
    });
    expect(result.stdout).not.toContain(secret);
    expect(result.stderr).not.toContain(secret);
    expect(artifact).not.toContain(secret);
    expect(artifact).not.toContain('ACL_BENCH_QWEN_API_KEY');
  });

  test('keeps bench run offline even when model credentials and a fetch preload are present', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-dry-regression-'));
    const receiptPath = join(directory, 'provider-receipt.json');
    const preloadPath = await modelFetchPreload(directory);
    const result = await runCli([
      'bench',
      'run',
      resolve(workspaceRoot, 'benchmark/servers'),
      '--batch',
      'calibration',
    ], {
      cwd: directory,
      env: {
        ACL_BENCH_QWEN_API_KEY: secret,
        ACL_BENCH_TEST_RECEIPT: receiptPath,
        NODE_OPTIONS: `--import=${pathToFileURL(preloadPath).href}`,
      },
    });

    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: 'dry-run', usageKind: 'planned' });
    await expect(stat(receiptPath)).rejects.toThrow();
  });
});
