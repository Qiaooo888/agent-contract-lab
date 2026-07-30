import {
  NormalizedToolSchema,
  assertJsonSerializable,
  hashContract,
  type JsonValue,
  type NormalizedTool,
} from '@acl/core';
import type { Client } from '@modelcontextprotocol/client';
import type { ProtocolNegotiationEvidence } from './negotiation.js';
import {
  ServerConfigSchema,
  type ServerConfig,
} from './config.js';
import { connectHttp } from './http.js';
import { connectStdio } from './stdio.js';
import { normalizeCallToolResult } from './tool-result.js';
import {
  UnsupportedTaskCapabilityError,
  createTaskClient,
  isTasksExtensionAdvertised,
  type TaskClient,
  type TaskTransportOwner,
} from './tasks.js';

export { ServerConfigSchema } from './config.js';
export type { ServerConfig } from './config.js';
export {
  classifyModernDiscoveryResponse,
  createProtocolNegotiationEvidence,
} from './negotiation.js';
export type {
  ConnectionMode,
  ProtocolNegotiationEvidence,
} from './negotiation.js';
export { probeStdioServer } from './strict-stdio-probe.js';
export type { StrictDiscoveryVerdict } from './strict-stdio-probe.js';
export { probeHttpServer } from './strict-http-probe.js';
export type { StrictHttpDiscoveryVerdict } from './strict-http-probe.js';
export { normalizeCallToolResult } from './tool-result.js';
export {
  CancelTaskResultSchema,
  GetTaskResultSchema,
  TASKS_EXTENSION_ID,
  TaskErrorSchema,
  TaskHandleSchema,
  TaskInputRequestSchema,
  TaskInputRequestsSchema,
  TaskInputResponsesSchema,
  TaskJsonObjectSchema,
  TaskJsonValueSchema,
  TaskStateSchema,
  TaskStatusSchema,
  UnsupportedTaskCapabilityError,
  UpdateTaskResultSchema,
  isTasksExtensionAdvertised,
} from './tasks.js';
export type {
  CancelTaskResult,
  GetTaskResult,
  TaskClient,
  TaskError,
  TaskHandle,
  TaskInputRequest,
  TaskInputRequests,
  TaskInputResponses,
  TaskState,
  TaskStatus,
  UpdateTaskResult,
  WaitForTaskOptions,
} from './tasks.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface DiscoveryOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  /**
   * PEM-encoded CA certificate(s) explicitly trusted for this connection.
   * Intended for local servers with a private test or development CA.
   */
  tlsCa?: string;
}

export interface ProtocolAdapter {
  readonly negotiation: ProtocolNegotiationEvidence;
  /** True only when the live modern discovery result advertised MCP Tasks. */
  readonly tasksExtensionAdvertised: boolean;
  readonly tasks?: TaskClient;
  discoverTools(): Promise<NormalizedTool[]>;
  callTool(
    name: string,
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<JsonValue>;
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface DiscoveryResult {
  tools: NormalizedTool[];
  callTool(
    name: string,
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<JsonValue>;
  close(): Promise<void>;
}

interface InternalConnection {
  readonly client: Client;
  readonly sourceProtocolVersion: string;
  readonly negotiation: ProtocolNegotiationEvidence;
  readonly taskTransport: TaskTransportOwner;
  readonly timeoutMs: number;
  run<T>(
    operation: Promise<T>,
    label: string,
    deadline?: { durationMs: number; message: string },
  ): Promise<T>;
  close(): Promise<void>;
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new TypeError(`${name} must be a positive integer`);
  }
  return resolved;
}

function jsonValue(value: unknown, context: string): JsonValue {
  try {
    assertJsonSerializable(value);
    return value;
  } catch (error) {
    throw new TypeError(`${context} was not JSON-serializable`, { cause: error });
  }
}

function jsonObject(value: unknown, context: string): Record<string, JsonValue> {
  const serializable = jsonValue(value, context);
  if (serializable === null || Array.isArray(serializable) || typeof serializable !== 'object') {
    throw new TypeError(`${context} must be a JSON object`);
  }
  return serializable;
}

async function listAllTools(
  connection: InternalConnection,
  transport: NormalizedTool['transport'],
  serverIdentifier: string,
): Promise<NormalizedTool[]> {
  const normalized: NormalizedTool[] = [];
  const seenCursors = new Set<string>();
  const timeoutMessage = `MCP tool discovery timed out after ${connection.timeoutMs} ms`;
  const deadline = Date.now() + connection.timeoutMs;
  // v2 aggregates the no-cursor call internally. Supplying an explicit
  // empty first cursor keeps pagination, deadlines, and repeated-cursor
  // protection at this adapter boundary.
  let cursor: string | undefined = '';

  do {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(timeoutMessage);
    }
    const page: Awaited<ReturnType<Client['listTools']>> = await connection.run(
      connection.client.listTools({ cursor: cursor ?? '' }),
      'MCP tool discovery',
      { durationMs: remainingMs, message: timeoutMessage },
    );
    for (const tool of page.tools) {
      const contract = {
        name: tool.name,
        ...(tool.title === undefined ? {} : { title: tool.title }),
        ...(tool.description === undefined ? {} : { description: tool.description }),
        inputSchema: jsonObject(tool.inputSchema, `Input schema for ${tool.name}`),
        ...(tool.outputSchema === undefined
          ? {}
          : { outputSchema: jsonObject(tool.outputSchema, `Output schema for ${tool.name}`) }),
        annotations: jsonObject(tool.annotations ?? {}, `Annotations for ${tool.name}`),
        sourceProtocolVersion: connection.sourceProtocolVersion,
        transport,
        serverIdentifier,
      };
      normalized.push(NormalizedToolSchema.parse({
        ...contract,
        contractHash: hashContract(contract),
      }));
    }
    cursor = page.nextCursor;
    if (cursor !== undefined) {
      if (seenCursors.has(cursor)) {
        throw new Error(`MCP tool discovery returned repeated cursor ${JSON.stringify(cursor)}`);
      }
      seenCursors.add(cursor);
    }
  } while (cursor !== undefined);

  return normalized;
}

export async function connectServer(
  input: ServerConfig,
  options: DiscoveryOptions = {},
): Promise<ProtocolAdapter> {
  const config = ServerConfigSchema.parse(input);
  const timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, 'timeoutMs');
  const maxOutputBytes = positiveInteger(
    options.maxOutputBytes,
    DEFAULT_MAX_OUTPUT_BYTES,
    'maxOutputBytes',
  );
  const connection: InternalConnection = config.transport === 'stdio'
    ? await connectStdio(config, timeoutMs, maxOutputBytes)
    : await connectHttp(config, timeoutMs, options.tlsCa);
  const serverIdentifier = connection.client.getServerVersion()?.name
    ?? (config.transport === 'stdio' ? config.command : new URL(config.url).host);

  let closed = false;
  const close = async () => {
    if (closed) {
      return;
    }
    closed = true;
    connection.taskTransport.shutdownTaskRequests();
    await connection.close();
  };
  const ensureOpen = () => {
    if (closed) {
      throw new Error('MCP adapter is closed');
    }
  };

  const tasks = connection.negotiation.protocolVersion === '2026-07-28'
    ? (() => {
        try {
          return createTaskClient({
            client: connection.client,
            negotiation: connection.negotiation,
            transport: config.transport,
            taskTransport: connection.taskTransport,
            timeoutMs: connection.timeoutMs,
            ensureOpen,
          });
        } catch (error) {
          if (error instanceof UnsupportedTaskCapabilityError) {
            return undefined;
          }
          throw error;
        }
      })()
    : undefined;

  return {
    negotiation: connection.negotiation,
    tasksExtensionAdvertised: isTasksExtensionAdvertised(connection.client),
    ...(tasks === undefined ? {} : { tasks }),
    async discoverTools() {
      ensureOpen();
      return listAllTools(connection, config.transport, serverIdentifier);
    },
    async callTool(name, args = {}, callOptions = {}) {
      ensureOpen();
      const safeArgs = jsonObject(args, `Arguments for ${name}`);
      const result = await connection.run(
        connection.client.callTool(
          { name, arguments: safeArgs },
          callOptions.signal === undefined ? undefined : { signal: callOptions.signal },
        ),
        `MCP tool call ${name}`,
      );
      return normalizeCallToolResult(result);
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

export async function discoverTools(
  config: ServerConfig,
  options: DiscoveryOptions = {},
): Promise<DiscoveryResult> {
  const adapter = await connectServer(config, options);
  try {
    const tools = await adapter.discoverTools();
    return {
      tools,
      callTool: adapter.callTool.bind(adapter),
      close: adapter.close.bind(adapter),
    };
  } catch (error) {
    await adapter.close();
    throw error;
  }
}
