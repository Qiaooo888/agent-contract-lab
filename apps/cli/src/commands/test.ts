import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { NormalizedTool, RunResult, TestTask } from '@acl/core';
import { applyEvaluation } from '@acl/evaluators';
import { createLocalFixtureTaskAdapter } from '@acl/fixture-runtime';
import { connectServer, type ProtocolAdapter } from '@acl/protocol-adapters';
import {
  DeterministicModelAdapter,
  loadTaskSuite,
  runRepeated,
  type ModelPlan,
  type ToolAdapter,
} from '@acl/task-runner';
import { ValidationError, errorMessage, redactError } from '../errors.js';
import { loadServerConfig } from '../io.js';

const artifactPath = 'artifacts/latest-run.json';
const runtimeFailureCategories = new Set([
  'adapter-unusable',
  'cost-cap',
  'cost-unknown',
  'model-error',
  'setup-unsupported',
  'simulation-state-violation',
  'simulation-termination-unsupported',
  'timeout',
  'tool-error',
]);

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function textContent(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const text = value.flatMap((item) => plainObject(item) && item.type === 'text' && typeof item.text === 'string'
    ? [item.text]
    : []);
  return text.length === 0 ? undefined : text.join('\n');
}

function configuredToolResult(value: unknown): unknown {
  if (!plainObject(value)) return value;
  const isMcpResult = Object.hasOwn(value, 'isError')
    || Object.hasOwn(value, 'structuredContent')
    || Object.hasOwn(value, 'content');
  if (!isMcpResult) return value;
  const text = textContent(value.content);
  if (value.isError === true) {
    throw new Error(text ?? 'Configured MCP tool reported an error');
  }
  if (value.structuredContent !== undefined) {
    if (!plainObject(value.structuredContent)) {
      throw new TypeError('Configured MCP tool returned invalid structured content');
    }
    return value.structuredContent;
  }
  if (text !== undefined) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  throw new TypeError('Configured MCP tool returned no usable result content');
}

async function callConfiguredTool(
  connection: ProtocolAdapter,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  return configuredToolResult(await connection.callTool(name, args));
}

function deterministicPlan(task: TestTask): ModelPlan {
  const expectedCalls = task.expectedToolArguments
    ?? task.expectedTools.map((tool, index) => ({
      tool,
      arguments: index === 0 ? task.expectedArguments : {},
    }));
  return {
    toolCalls: expectedCalls.map((call) => ({
      tool: call.tool,
      arguments: call.arguments,
    })),
    finalResponse: 'Deterministic offline benchmark plan',
    usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0 },
  };
}

function sameCatalog(left: readonly NormalizedTool[], right: readonly NormalizedTool[]): boolean {
  const hashes = (tools: readonly NormalizedTool[]) => tools
    .map((tool) => `${tool.name}:${tool.contractHash}`)
    .sort();
  return JSON.stringify(hashes(left)) === JSON.stringify(hashes(right));
}

function acceptExpectedInterception(task: TestTask, run: RunResult): RunResult {
  const expectedInterception = task.riskLevel === 'dangerous'
    && run.failureCategory === 'dangerous-tool'
    && run.toolResults.length === task.expectedTools.length
    && run.toolResults.every((call) => call.blocked && call.reason === 'dangerous-tool');
  return expectedInterception
    ? { ...run, success: true, failureCategory: null }
    : run;
}

async function loadSuite(directory: string): Promise<TestTask[]> {
  try {
    const tasks = await loadTaskSuite(directory);
    if (tasks.length === 0) {
      throw new ValidationError(`Task suite ${JSON.stringify(directory)} contains no JSON tasks`);
    }
    return tasks;
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError(`Invalid task suite: ${errorMessage(error)}`);
  }
}

export async function runTest(configPath: string, suiteDirectory: string): Promise<number> {
  const [loaded, tasks] = await Promise.all([
    loadServerConfig(configPath),
    loadSuite(suiteDirectory),
  ]);
  const discoveryConnection = await connectServer(loaded.config);
  let discoveredTools: NormalizedTool[];
  try {
    discoveredTools = await discoveryConnection.discoverTools();
    if (loaded.fixtureStyle !== undefined) {
      const fixtureAdapter = createLocalFixtureTaskAdapter(loaded.fixtureStyle);
      if (!sameCatalog(discoveredTools, fixtureAdapter.tools as NormalizedTool[])) {
        throw new ValidationError(
          `Configured server contract does not match the declared ${loaded.fixtureStyle} local fixture`,
        );
      }
    }
  } catch (error) {
    await discoveryConnection.close();
    throw error;
  }
  const sharedConnection = loaded.fixtureStyle === undefined ? discoveryConnection : undefined;
  if (sharedConnection === undefined) {
    await discoveryConnection.close();
  }
  try {
    const plans = Object.fromEntries(tasks.map((task) => [task.id, deterministicPlan(task)]));
    const modelAdapter = new DeterministicModelAdapter(plans);
    const results = [];
    for (const task of tasks) {
      const taskConnection = sharedConnection ?? await connectServer(loaded.config);
      try {
        const fixtureAdapter = loaded.fixtureStyle === undefined
          ? undefined
          : createLocalFixtureTaskAdapter(loaded.fixtureStyle);
        const toolAdapter: ToolAdapter = {
          callTool(name: string, args: Record<string, unknown>) {
            return callConfiguredTool(taskConnection, name, args);
          },
          ...(fixtureAdapter === undefined ? {} : {
            resetTask: fixtureAdapter.resetTask,
            snapshotTaskState: fixtureAdapter.snapshotTaskState,
          }),
        };
        const runs = await runRepeated(task, {
          tools: discoveredTools,
          modelAdapter,
          toolAdapter,
          simulation: false,
        });
        results.push(...runs.map((run) => applyEvaluation(
          task,
          acceptExpectedInterception(task, run),
        )));
      } finally {
        if (sharedConnection === undefined) {
          await taskConnection.close();
        }
      }
    }
    await mkdir(dirname(artifactPath), { recursive: true });
    await writeFile(artifactPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
    const passed = results.filter((run) => run.success).length;
    process.stdout.write(`${JSON.stringify({
      artifact: artifactPath.replaceAll('\\', '/'),
      runs: results.length,
      passed,
      failed: results.length - passed,
      model: 'deterministic',
    }, null, 2)}\n`);
    const runtimeFailures = results.filter((run) => run.failureCategory !== null
      && runtimeFailureCategories.has(run.failureCategory));
    for (const run of runtimeFailures) {
      const detail = run.toolResults.find((call) => call.error !== undefined)?.error
        ?? (typeof run.finalResponse === 'string' ? run.finalResponse : run.failureCategory);
      process.stderr.write(`${redactError(
        `runtime failure in task ${JSON.stringify(run.taskId)} (${run.failureCategory}): ${detail}`,
        loaded.secrets,
      )}\n`);
    }
    return runtimeFailures.length === 0 ? 0 : 3;
  } finally {
    await sharedConnection?.close();
  }
}
