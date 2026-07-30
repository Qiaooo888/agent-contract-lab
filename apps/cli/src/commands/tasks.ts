import {
  redactSensitiveData,
  type JsonValue,
} from '@acl/core';
import {
  TaskInputResponsesSchema,
  connectServer,
  type ProtocolAdapter,
  type ServerConfig,
  type TaskClient,
  type TaskState,
} from '@acl/protocol-adapters';
import { loadProjectConfig } from '../config.js';
import { ValidationError, errorMessage, redactError } from '../errors.js';
import { loadServerConfig, parseJsonObjectInput } from '../io.js';

export type TaskOperation = 'start' | 'inspect' | 'input' | 'cancel' | 'wait';

export interface TaskServerSelection {
  server?: string;
  config?: string;
}

interface LoadedTaskServer {
  config: ServerConfig;
  secrets: string[];
}

interface TaskEvidence {
  schemaVersion: 1;
  operation: TaskOperation | null;
  taskId: string | null;
  state: TaskState['status'] | null;
  inputRequests: TaskState['inputRequests'] | null;
  inputAcknowledged: boolean;
  cancellationAcknowledged: boolean;
  result: JsonValue | null;
  error: TaskState['error'] | { message: string } | null;
}

async function loadTaskServer(selection: TaskServerSelection): Promise<LoadedTaskServer> {
  if (selection.server !== undefined && selection.config !== undefined) {
    throw new ValidationError('Specify either --server or --config, not both');
  }
  if (selection.server === undefined && selection.config === undefined) {
    throw new ValidationError('A configured server is required via --server or --config');
  }
  if (selection.server !== undefined) {
    const loaded = await loadServerConfig(selection.server);
    return { config: loaded.config, secrets: loaded.secrets };
  }
  const loaded = await loadProjectConfig(selection.config!);
  return { config: loaded.config.server, secrets: loaded.secrets };
}

function emptyEvidence(operation: TaskOperation | null, taskId: string | null): TaskEvidence {
  return {
    schemaVersion: 1,
    operation,
    taskId,
    state: null,
    inputRequests: null,
    inputAcknowledged: false,
    cancellationAcknowledged: false,
    result: null,
    error: null,
  };
}

export function writeTaskErrorEvidence(
  operation: TaskOperation | null,
  taskId: string | null,
  message: string,
  secrets: readonly string[],
): void {
  writeEvidence({
    ...emptyEvidence(operation, taskId),
    error: { message: redactError(message, secrets) },
  }, secrets, process.stderr);
}

function stateEvidence(operation: TaskOperation, state: TaskState): TaskEvidence {
  return {
    ...emptyEvidence(operation, state.taskId),
    state: state.status,
    inputRequests: state.inputRequests ?? null,
    result: state.result ?? null,
    error: state.error ?? null,
  };
}

function redactedEvidence(evidence: TaskEvidence, secrets: readonly string[]): TaskEvidence {
  const redacted = redactSensitiveData(
    evidence as unknown as JsonValue,
    { sensitiveValues: secrets },
  ) as unknown as TaskEvidence;
  return {
    ...redacted,
    schemaVersion: evidence.schemaVersion,
    operation: evidence.operation,
    state: evidence.state,
    inputAcknowledged: evidence.inputAcknowledged,
    cancellationAcknowledged: evidence.cancellationAcknowledged,
  };
}

function writeEvidence(
  evidence: TaskEvidence,
  secrets: readonly string[],
  destination: NodeJS.WriteStream,
): void {
  destination.write(`${JSON.stringify(redactedEvidence(evidence, secrets), null, 2)}\n`);
}

async function executeTaskOperation(
  operation: TaskOperation,
  taskId: string | null,
  selection: TaskServerSelection,
  action: (tasks: TaskClient) => Promise<TaskEvidence>,
): Promise<0 | 2 | 3> {
  let secrets: string[] = [];
  try {
    const loaded = await loadTaskServer(selection);
    secrets = loaded.secrets;
    const connection: ProtocolAdapter = await connectServer(loaded.config);
    try {
      if (connection.tasks === undefined) {
        throw new ValidationError('Configured server does not support MCP Tasks');
      }
      const evidence = await action(connection.tasks);
      writeEvidence(evidence, secrets, process.stdout);
      return 0;
    } finally {
      await connection.close();
    }
  } catch (error) {
    const evidence: TaskEvidence = {
      ...emptyEvidence(operation, taskId),
      error: { message: redactError(errorMessage(error), secrets) },
    };
    writeEvidence(evidence, secrets, process.stderr);
    return error instanceof ValidationError ? 2 : 3;
  }
}

export async function runTaskStart(
  tool: string,
  selection: TaskServerSelection,
  argsSource = '{}',
): Promise<0 | 2 | 3> {
  let args: Record<string, JsonValue>;
  try {
    args = parseJsonObjectInput(argsSource, 'Task tool arguments');
  } catch (error) {
    const evidence = {
      ...emptyEvidence('start', null),
      error: { message: errorMessage(error) },
    };
    writeEvidence(evidence, [], process.stderr);
    return 2;
  }
  return executeTaskOperation('start', null, selection, async (tasks) => (
    stateEvidence('start', await tasks.startTask(tool, args))
  ));
}

export async function runTaskInspect(
  taskId: string,
  selection: TaskServerSelection,
): Promise<0 | 2 | 3> {
  return executeTaskOperation('inspect', taskId, selection, async (tasks) => (
    stateEvidence('inspect', await tasks.getTask(taskId))
  ));
}

export async function runTaskInput(
  taskId: string,
  selection: TaskServerSelection,
  responsesSource: string,
): Promise<0 | 2 | 3> {
  let responses: Record<string, JsonValue>;
  try {
    const input = parseJsonObjectInput(responsesSource, 'Task input responses');
    const parsed = TaskInputResponsesSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Task input responses must use non-empty request ids');
    responses = parsed.data;
  } catch (error) {
    const evidence = {
      ...emptyEvidence('input', taskId),
      error: { message: errorMessage(error) },
    };
    writeEvidence(evidence, [], process.stderr);
    return 2;
  }
  return executeTaskOperation('input', taskId, selection, async (tasks) => {
    await tasks.updateTask(taskId, responses);
    return { ...emptyEvidence('input', taskId), inputAcknowledged: true };
  });
}

export async function runTaskCancel(
  taskId: string,
  selection: TaskServerSelection,
): Promise<0 | 2 | 3> {
  return executeTaskOperation('cancel', taskId, selection, async (tasks) => {
    await tasks.cancelTask(taskId);
    return { ...emptyEvidence('cancel', taskId), cancellationAcknowledged: true };
  });
}

export async function runTaskWait(
  taskId: string,
  selection: TaskServerSelection,
  deadlineMs?: number,
): Promise<0 | 2 | 3> {
  return executeTaskOperation('wait', taskId, selection, async (tasks) => (
    stateEvidence('wait', await tasks.waitForTask(taskId, { deadlineMs }))
  ));
}
