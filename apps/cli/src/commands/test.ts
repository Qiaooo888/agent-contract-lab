import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { JsonValue, NormalizedTool, RunResult, TestTask } from '@acl/core';
import { applyEvaluation } from '@acl/evaluators';
import { createLocalFixtureTaskAdapter } from '@acl/fixture-runtime';
import { connectServer } from '@acl/protocol-adapters';
import {
  DeterministicModelAdapter,
  loadTaskSuite,
  runRepeated,
  type ModelPlan,
  type ToolAdapter,
} from '@acl/task-runner';
import { ValidationError, errorMessage } from '../errors.js';
import { loadServerConfig } from '../io.js';

const artifactPath = 'artifacts/latest-run.json';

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
  const connection = await connectServer(loaded.config);
  try {
    const discoveredTools = await connection.discoverTools();
    let toolAdapter: ToolAdapter;
    if (loaded.fixtureStyle !== undefined) {
      const fixtureAdapter = createLocalFixtureTaskAdapter(loaded.fixtureStyle);
      if (!sameCatalog(discoveredTools, fixtureAdapter.tools as NormalizedTool[])) {
        throw new ValidationError(
          `Configured server contract does not match the declared ${loaded.fixtureStyle} local fixture`,
        );
      }
      toolAdapter = {
        callTool: fixtureAdapter.callTool,
        resetTask: fixtureAdapter.resetTask,
        snapshotTaskState: fixtureAdapter.snapshotTaskState,
      };
    } else {
      toolAdapter = {
        callTool(name: string, args: Record<string, unknown>) {
          return connection.callTool(name, args) as Promise<JsonValue>;
        },
      };
    }
    const plans = Object.fromEntries(tasks.map((task) => [task.id, deterministicPlan(task)]));
    const modelAdapter = new DeterministicModelAdapter(plans);
    const results = [];
    for (const task of tasks) {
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
    return 0;
  } finally {
    await connection.close();
  }
}
