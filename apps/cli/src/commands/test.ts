import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  RunResultSchema,
  redactRunResult,
  type NormalizedTool,
  type RunResult,
  type TestTask,
} from '@acl/core';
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

async function callConfiguredTool(
  connection: ProtocolAdapter,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  return connection.callTool(name, args, { signal });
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
  await discoveryConnection.close();
  // Every suite task owns its connection. A timeout can therefore close and
  // await the real transport without invalidating or overlapping a later task.
  const plans = Object.fromEntries(tasks.map((task) => [task.id, deterministicPlan(task)]));
  const modelAdapter = new DeterministicModelAdapter(plans);
  const results: RunResult[] = [];
  for (const task of tasks) {
    const taskConnection = await connectServer(loaded.config);
    try {
      const fixtureAdapter = loaded.fixtureStyle === undefined
        ? undefined
        : createLocalFixtureTaskAdapter(loaded.fixtureStyle);
      const toolAdapter: ToolAdapter = {
        callTool(name: string, args: Record<string, unknown>, context: { signal: AbortSignal }) {
          return callConfiguredTool(taskConnection, name, args, context.signal);
        },
        close: () => taskConnection.close(),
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
      results.push(...runs.map((run) => RunResultSchema.parse(
        applyEvaluation(task, acceptExpectedInterception(task, run)),
      )));
    } finally {
      await taskConnection.close();
    }
  }
  const passed = results.filter((run) => run.success).length;
  const runtimeFailures = results.filter((run) => run.failureCategory !== null
    && runtimeFailureCategories.has(run.failureCategory));
  const persistedResults = results.map((run) => RunResultSchema.parse(
    redactRunResult(run, { sensitiveValues: loaded.secrets }),
  ));
  await mkdir(dirname(artifactPath), { recursive: true });
  await writeFile(artifactPath, `${JSON.stringify(persistedResults, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({
    artifact: artifactPath.replaceAll('\\', '/'),
    runs: results.length,
    passed,
    failed: results.length - passed,
    model: 'deterministic',
  }, null, 2)}\n`);
  for (const run of runtimeFailures) {
    const safeRun = redactRunResult(run, { sensitiveValues: loaded.secrets });
    const detail = safeRun.toolResults.find((call) => call.error !== undefined)?.error
      ?? (typeof safeRun.finalResponse === 'string' ? safeRun.finalResponse : safeRun.failureCategory);
    process.stderr.write(`${redactError(
      `runtime failure in task ${JSON.stringify(safeRun.taskId)} (${safeRun.failureCategory}): ${detail}`,
      loaded.secrets,
    )}\n`);
  }
  return runtimeFailures.length === 0 ? 0 : 3;
}
