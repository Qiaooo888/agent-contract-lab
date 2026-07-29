import {
  RunResultSchema,
  redactRunResult,
  type JsonValue,
  type NormalizedTool,
  type RunResult,
  type TestTask,
} from '@acl/core';
import { applyEvaluation } from '@acl/evaluators';
import { createLocalFixtureTaskAdapter } from '@acl/fixture-runtime';
import { connectServer, ServerConfigSchema, type ProtocolAdapter } from '@acl/protocol-adapters';
import {
  DeterministicModelAdapter,
  classifyMutating,
  loadTaskSuite,
  runRepeated,
  type ModelAdapter,
  type ModelPlan,
  type ToolAdapter,
} from '@acl/task-runner';
import { ValidationError, errorMessage, redactError } from '../errors.js';
import { loadServerConfig } from '../io.js';
import { loadProjectConfig, type ProjectConfig, type SafetyMode } from '../config.js';
import { ensureSafeArtifactPath, writeArtifactFile } from '../artifacts.js';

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

export interface RunTestOptions {
  projectConfigPath?: string;
  ids?: readonly string[];
  tags?: readonly string[];
  repeat?: number;
  continueOnError?: boolean;
  automation?: boolean;
}

interface TestConfiguration {
  server: ProjectConfig['server'];
  fixtureStyle?: 'adversarial' | 'good';
  secrets: string[];
  safetyMode: SafetyMode;
  model?: ProjectConfig['model'];
  execution?: ProjectConfig['execution'];
}

interface ConnectedTaskToolAdapter extends ToolAdapter {
  protocolNegotiation(): ProtocolAdapter['negotiation'];
}

function selectTasks(
  tasks: readonly TestTask[],
  ids: readonly string[] = [],
  tags: readonly string[] = [],
): TestTask[] {
  const selected = tasks.filter((task) => (
    (ids.length === 0 || ids.includes(task.id))
    && (tags.length === 0 || tags.every((tag) => task.tags.includes(tag)))
  ));
  if (selected.length === 0) {
    throw new ValidationError('No tasks matched the requested --id and --tag filters');
  }
  return selected;
}

function configuredTools(tools: readonly NormalizedTool[], mode: SafetyMode): NormalizedTool[] {
  return tools.map((tool) => {
    const denied = mode === 'deny';
    const confirmedReadOnly = tool.annotations.readOnlyHint === true && !classifyMutating(tool);
    if (!denied && confirmedReadOnly) return tool;
    return {
      ...tool,
      annotations: { ...(tool.annotations as Record<string, JsonValue>), dangerous: true },
    };
  });
}

function validateExecutionSafety(mode: SafetyMode): void {
  if (mode === 'mock') {
    throw new ValidationError('Safety mode mock requires trusted mock evidence, which this CLI cannot configure');
  }
  if (mode === 'sandbox') {
    throw new ValidationError('Safety mode sandbox requires trusted sandbox evidence, which this CLI cannot configure');
  }
  if (mode === 'require-confirmation') {
    throw new ValidationError('Safety mode require-confirmation requires interactive confirmation, which this CLI does not support');
  }
}

function modelForTasks(tasks: readonly TestTask[]): ModelAdapter {
  const plans = Object.fromEntries(tasks.map((task) => [task.id, deterministicPlan(task)]));
  return new DeterministicModelAdapter(plans);
}

async function createTaskToolAdapter(configuration: TestConfiguration): Promise<ConnectedTaskToolAdapter> {
  let connection = await connectServer(configuration.server);
  const fixtureAdapter = configuration.fixtureStyle === undefined
    ? undefined
    : createLocalFixtureTaskAdapter(configuration.fixtureStyle);
  return {
    protocolNegotiation: () => connection.negotiation,
    callTool(name: string, args: Record<string, unknown>, context: { signal: AbortSignal }) {
      return callConfiguredTool(connection, name, args, context.signal);
    },
    close: () => connection.close(),
    ...(fixtureAdapter === undefined ? {} : {
      async resetTask(setup: Record<string, JsonValue>, context: { signal: AbortSignal }) {
        await fixtureAdapter.resetTask(setup, context);
        await connection.close();
        connection = await connectServer(configuration.server);
        const restartedTools = await connection.discoverTools();
        if (!sameCatalog(restartedTools, fixtureAdapter.tools as NormalizedTool[])) {
          await connection.close();
          throw new ValidationError(
            `Restarted server contract does not match the declared ${configuration.fixtureStyle} local fixture`,
          );
        }
      },
      snapshotTaskState: fixtureAdapter.snapshotTaskState,
    }),
  };
}

export async function runTest(
  configPath: string | undefined,
  suiteDirectory: string | undefined,
  options: RunTestOptions = {},
): Promise<number> {
  if (configPath !== undefined && options.projectConfigPath !== undefined) {
    throw new ValidationError('Specify either <server-config> or --config, not both');
  }
  if (configPath === undefined && options.projectConfigPath === undefined) {
    throw new ValidationError('A <server-config> or --config project path is required');
  }
  let configuration: TestConfiguration;
  let configuredSuite = suiteDirectory;
  if (options.projectConfigPath !== undefined) {
    const loaded = await loadProjectConfig(options.projectConfigPath, { automation: options.automation });
    validateExecutionSafety(loaded.config.safety.mode);
    configuration = {
      server: loaded.config.server,
      secrets: loaded.secrets,
      safetyMode: loaded.config.safety.mode,
      ...(loaded.config.localFixture === undefined ? {} : { fixtureStyle: loaded.config.localFixture }),
      model: loaded.config.model,
      execution: loaded.config.execution,
    };
    configuredSuite ??= loaded.config.tasks.suite;
  } else {
    const loaded = await loadServerConfig(configPath!);
    configuration = {
      server: ServerConfigSchema.parse(loaded.config),
      secrets: loaded.secrets,
      safetyMode: 'dry-run',
      ...(loaded.fixtureStyle === undefined ? {} : { fixtureStyle: loaded.fixtureStyle }),
    };
  }
  if (configuration.model?.kind === 'openai-compatible') {
    throw new ValidationError(
      'openai-compatible models are library-only in this release; CLI pricing and repeat policy are not audited',
    );
  }
  if (configuredSuite === undefined) {
    throw new ValidationError('--suite is required when using a server configuration');
  }
  const tasks = selectTasks(await loadSuite(configuredSuite), options.ids, options.tags)
    .map((task) => configuration.execution === undefined
      ? task
      : { ...task, timeout: Math.min(task.timeout, configuration.execution.timeoutMs) });
  await ensureSafeArtifactPath(artifactPath, 'Run artifact');
  const discoveredCatalogConnection = await connectServer(configuration.server);
  let discoveredTools: NormalizedTool[];
  try {
    discoveredTools = await discoveredCatalogConnection.discoverTools();
    if (configuration.fixtureStyle !== undefined) {
      const fixtureAdapter = createLocalFixtureTaskAdapter(configuration.fixtureStyle);
      if (!sameCatalog(discoveredTools, fixtureAdapter.tools as NormalizedTool[])) {
        throw new ValidationError(
          `Configured server contract does not match the declared ${configuration.fixtureStyle} local fixture`,
        );
      }
    }
  } finally {
    await discoveredCatalogConnection.close();
  }
  // Every suite task owns its connection. A timeout can therefore close and
  // await the real transport without invalidating or overlapping a later task.
  discoveredTools = configuredTools(discoveredTools, configuration.safetyMode);
  const modelAdapter = modelForTasks(tasks);
  const repeatCount = options.repeat ?? configuration.execution?.repeatCount;
  const continueOnError = options.continueOnError ?? configuration.execution?.continueOnError ?? true;
  const results: RunResult[] = [];
  for (const task of tasks) {
    const toolAdapter = await createTaskToolAdapter(configuration);
    try {
      const runs = await runRepeated(task, {
        tools: discoveredTools,
        modelAdapter,
        toolAdapter,
        simulation: false,
        protocolNegotiation: toolAdapter.protocolNegotiation,
      }, repeatCount);
      const evaluated = runs.map((run) => RunResultSchema.parse(
        applyEvaluation(task, acceptExpectedInterception(task, run)),
      ));
      results.push(...evaluated);
      if (!continueOnError && evaluated.some((run) => !run.success)) break;
    } finally {
      await toolAdapter.close?.();
    }
  }
  const passed = results.filter((run) => run.success).length;
  const runtimeFailures = results.filter((run) => run.failureCategory !== null
    && runtimeFailureCategories.has(run.failureCategory));
  const persistedResults = results.map((run) => RunResultSchema.parse(
    redactRunResult(run, { sensitiveValues: configuration.secrets }),
  ));
  await writeArtifactFile(artifactPath, `${JSON.stringify(persistedResults, null, 2)}\n`, {
    overwrite: true,
    label: 'Run artifact',
  });
  process.stdout.write(`${JSON.stringify({
    artifact: artifactPath.replaceAll('\\', '/'),
    runs: results.length,
    passed,
    failed: results.length - passed,
    model: modelAdapter.model,
  }, null, 2)}\n`);
  for (const run of runtimeFailures) {
    const safeRun = redactRunResult(run, { sensitiveValues: configuration.secrets });
    const detail = safeRun.toolResults.find((call) => call.error !== undefined)?.error
      ?? (typeof safeRun.finalResponse === 'string' ? safeRun.finalResponse : safeRun.failureCategory);
    process.stderr.write(`${redactError(
      `runtime failure in task ${JSON.stringify(safeRun.taskId)} (${safeRun.failureCategory}): ${detail}`,
      configuration.secrets,
    )}\n`);
  }
  return runtimeFailures.length === 0 ? 0 : 3;
}
