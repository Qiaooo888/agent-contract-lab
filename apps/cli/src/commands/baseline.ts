import { basename, extname } from 'node:path';
import { createBaselineArtifact, stableHash, type JsonValue, type RunResult } from '@acl/core';
import { connectServer } from '@acl/protocol-adapters';
import { loadTaskSuite } from '@acl/task-runner';
import { loadProjectConfig } from '../config.js';
import { ValidationError, errorMessage } from '../errors.js';
import { loadRuns } from '../io.js';
import { writeArtifactFile } from '../artifacts.js';

function modelSummary(runs: readonly RunResult[]): Record<string, JsonValue> {
  const summaries = runs.map((run) => run.modelConfiguration);
  const unique = [...new Map(summaries.map((summary) => [stableHash(summary), summary])).values()];
  return unique.length === 1 ? unique[0]! : { models: unique };
}

export async function runBaseline(
  runPath: string,
  configPath: string,
  outputPath: string,
  overwrite: boolean,
): Promise<number> {
  const [loadedRuns, loadedConfig] = await Promise.all([
    loadRuns(runPath),
    loadProjectConfig(configPath),
  ]);
  let allTasks;
  try {
    allTasks = await loadTaskSuite(loadedConfig.config.tasks.suite);
  } catch (error) {
    throw new ValidationError(`Invalid configured task suite: ${errorMessage(error)}`);
  }
  const requestedTaskIds = new Set(loadedRuns.runs.map((run) => run.taskId));
  const tasks = allTasks.filter((task) => requestedTaskIds.has(task.id));
  const foundTaskIds = new Set(tasks.map((task) => task.id));
  const missing = [...requestedTaskIds].filter((taskId) => !foundTaskIds.has(taskId));
  if (missing.length > 0) {
    throw new ValidationError(`Run artifact references tasks absent from the configured suite: ${missing.join(', ')}`);
  }
  const connection = await connectServer(loadedConfig.config.server);
  let tools;
  try {
    tools = await connection.discoverTools();
  } finally {
    await connection.close();
  }
  const extension = extname(outputPath);
  const artifact = createBaselineArtifact({
    name: basename(outputPath, extension),
    createdAt: new Date().toISOString(),
    tasks,
    tools,
    model: modelSummary(loadedRuns.runs),
    thresholds: loadedConfig.config.thresholds,
    runs: loadedRuns.runs,
  });
  await writeArtifactFile(outputPath, `${JSON.stringify(artifact, null, 2)}\n`, {
    overwrite,
    label: 'Baseline artifact',
    existsMessage: `Baseline ${JSON.stringify(outputPath)} already exists; use --overwrite`,
  });
  process.stdout.write(`${JSON.stringify({ artifact: outputPath, fingerprint: artifact.fingerprint }, null, 2)}\n`);
  return 0;
}
