import type {
  Client,
  JSONRPCMessage,
  MessageExtraInfo,
  Transport,
  TransportSendOptions,
} from '@modelcontextprotocol/client';
import { z } from 'zod';
import type { JsonValue } from '@acl/core';
import type { ProtocolNegotiationEvidence } from './negotiation.js';

export const TASKS_EXTENSION_ID = 'io.modelcontextprotocol/tasks';

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const MIN_POLL_INTERVAL_MS = 10;
const MAX_POLL_INTERVAL_MS = 5_000;

export const TaskStatusSchema = z.enum([
  'working',
  'input_required',
  'completed',
  'cancelled',
  'failed',
]);

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskJsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(TaskJsonValueSchema),
  z.record(z.string(), TaskJsonValueSchema),
]));

export const TaskJsonObjectSchema = z.record(z.string(), TaskJsonValueSchema);

export const TaskInputRequestSchema = z.object({
  method: z.string().min(1),
  params: TaskJsonObjectSchema,
}).strict();

export type TaskInputRequest = z.infer<typeof TaskInputRequestSchema>;

export const TaskInputRequestsSchema = z.record(
  z.string().min(1),
  TaskInputRequestSchema,
);

export type TaskInputRequests = z.infer<typeof TaskInputRequestsSchema>;

export const TaskInputResponsesSchema = z.record(
  z.string().min(1),
  TaskJsonValueSchema,
);

export type TaskInputResponses = z.infer<typeof TaskInputResponsesSchema>;

export const TaskErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: TaskJsonValueSchema.optional(),
}).strict();

export type TaskError = z.infer<typeof TaskErrorSchema>;

const TaskStateFields = {
  taskId: z.string().min(1),
  status: TaskStatusSchema,
  createdAt: z.iso.datetime({ offset: true }),
  lastUpdatedAt: z.iso.datetime({ offset: true }),
  ttlMs: z.number().int().nonnegative(),
  pollIntervalMs: z.number().int().positive().optional(),
  inputRequests: TaskInputRequestsSchema.optional(),
  result: TaskJsonValueSchema.optional(),
  error: TaskErrorSchema.optional(),
} as const;

export const TaskHandleSchema = z.object({
  resultType: z.literal('task'),
  ...TaskStateFields,
}).strict().transform((result) => {
  const { resultType: _resultType, ...task } = result;
  return task;
});

export type TaskHandle = z.infer<typeof TaskHandleSchema>;

export const TaskStateSchema = z.object({
  resultType: z.literal('complete'),
  ...TaskStateFields,
}).strict().transform((result) => {
  const { resultType: _resultType, ...task } = result;
  return task;
});

export type TaskState = z.infer<typeof TaskStateSchema>;

export const GetTaskResultSchema = TaskStateSchema;

export type GetTaskResult = z.infer<typeof GetTaskResultSchema>;

export const UpdateTaskResultSchema = z.object({
  resultType: z.literal('complete'),
}).strict().transform(() => ({}));

export type UpdateTaskResult = z.infer<typeof UpdateTaskResultSchema>;

export const CancelTaskResultSchema = z.object({
  resultType: z.literal('complete'),
}).strict().transform(() => ({}));

export type CancelTaskResult = z.infer<typeof CancelTaskResultSchema>;

const GetTaskParamsSchema = z.object({
  taskId: z.string().min(1),
}).strict();

const UpdateTaskParamsSchema = z.object({
  taskId: z.string().min(1),
  inputResponses: TaskInputResponsesSchema,
}).strict();

const CancelTaskParamsSchema = z.object({
  taskId: z.string().min(1),
}).strict();

export interface WaitForTaskOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
}

export interface TaskClient {
  startTask(name: string, args?: Record<string, JsonValue>): Promise<TaskHandle>;
  getTask(taskId: string): Promise<TaskState>;
  updateTask(taskId: string, inputResponses: TaskInputResponses): Promise<void>;
  cancelTask(taskId: string): Promise<void>;
  waitForTask(taskId: string, options?: WaitForTaskOptions): Promise<TaskState>;
}

export class UnsupportedTaskCapabilityError extends Error {
  constructor() {
    super('MCP Tasks require negotiated protocol 2026-07-28 and the advertised Tasks extension');
    this.name = 'UnsupportedTaskCapabilityError';
  }
}

interface TaskConnection {
  readonly client: Client;
  readonly negotiation: ProtocolNegotiationEvidence;
  readonly transport: 'stdio' | 'streamable-http';
  readonly taskTransport: TaskTransportOwner;
  readonly timeoutMs: number;
  ensureOpen(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isTasksExtensionAdvertised(client: Client): boolean {
  const capabilities = client.getDiscoverResult()?.capabilities;
  return isRecord(capabilities)
    && isRecord(capabilities.extensions)
    && Object.hasOwn(capabilities.extensions, TASKS_EXTENSION_ID);
}

interface TaskTransportRequester {
  request<T>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: z.ZodType<T>,
    options?: { signal?: AbortSignal; routingName?: string },
  ): Promise<T>;
}

interface PendingTaskRequest {
  readonly label: string;
  readonly schema: z.ZodType<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly callerSignal?: AbortSignal;
  readonly onCallerAbort?: () => void;
  readonly requestController: AbortController;
  readonly timer: NodeJS.Timeout;
}

function routedParams(
  params: Record<string, unknown>,
  routingName: string | undefined,
): Record<string, unknown> {
  if (routingName === undefined) {
    return params;
  }
  // StreamableHTTPClientTransport derives MCP-Name from params.name. Keep the
  // routing-only task name non-enumerable so JSON serialization sends only the
  // extension's actual taskId/inputResponses parameters.
  return Object.defineProperty(params, 'name', {
    configurable: true,
    enumerable: false,
    value: routingName,
  });
}

function taskEnvelope(
  negotiation: ProtocolNegotiationEvidence,
): Record<string, JsonValue> {
  return {
    'io.modelcontextprotocol/protocolVersion': negotiation.protocolVersion,
    'io.modelcontextprotocol/clientInfo': {
      name: 'agent-contract-lab',
      version: '0.1.0',
    },
    'io.modelcontextprotocol/clientCapabilities': {
      extensions: { [TASKS_EXTENSION_ID]: {} },
    },
  };
}

const TASK_REQUEST_ID_PREFIX = 'acl-task:';

/**
 * Owns a concrete transport before Client.connect so Client can exclusively
 * own this wrapper's callbacks while task correlation exclusively owns the
 * concrete transport callbacks and its disjoint string response IDs.
 */
export interface TaskTransportOwner extends Transport {
  createTaskRequester(
    negotiation: ProtocolNegotiationEvidence,
    connectionTimeoutMs: number,
  ): TaskTransportRequester;
  shutdownTaskRequests(): void;
}

class OwnedTaskTransport implements TaskTransportOwner {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: <T extends JSONRPCMessage>(message: T, extra?: MessageExtraInfo) => void;

  private readonly pending = new Map<string, PendingTaskRequest>();
  private nextId = 1;
  private closed = false;
  private negotiation?: ProtocolNegotiationEvidence;
  private connectionTimeoutMs?: number;

  constructor(private readonly inner: Transport) {
    inner.onmessage = (message, extra) => this.receive(message, extra);
    inner.onerror = (error) => this.onerror?.(error);
    inner.onclose = () => this.finishClose();
  }

  get hasPerRequestStream(): boolean | undefined {
    return this.inner.hasPerRequestStream;
  }

  get sessionId(): string | undefined {
    return this.inner.sessionId;
  }

  set sessionId(value: string | undefined) {
    this.inner.sessionId = value;
  }

  async start(): Promise<void> {
    await this.inner.start();
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    await this.inner.send(message, options);
  }

  async close(): Promise<void> {
    this.shutdownTaskRequests();
    await this.inner.close();
    this.finishClose();
  }

  setProtocolVersion(version: string): void {
    this.inner.setProtocolVersion?.(version);
  }

  setSupportedProtocolVersions(versions: string[]): void {
    this.inner.setSupportedProtocolVersions?.(versions);
  }

  createTaskRequester(
    negotiation: ProtocolNegotiationEvidence,
    connectionTimeoutMs: number,
  ): TaskTransportRequester {
    if (this.negotiation !== undefined) {
      throw new Error('MCP Tasks requester was already created');
    }
    this.negotiation = negotiation;
    this.connectionTimeoutMs = connectionTimeoutMs;
    return { request: this.requestTask.bind(this) };
  }

  shutdownTaskRequests(): void {
    const error = new Error('MCP task request ended because the connection closed');
    for (const id of [...this.pending.keys()]) {
      this.settle(id, error, undefined, true);
    }
  }

  private finishClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.shutdownTaskRequests();
    this.onclose?.();
  }

  private receive(message: JSONRPCMessage, extra?: MessageExtraInfo): void {
    const id = 'id' in message && typeof message.id === 'string' ? message.id : undefined;
    const isOwnedResponse = id?.startsWith(TASK_REQUEST_ID_PREFIX) === true
      && ('result' in message || 'error' in message);
    if (!isOwnedResponse || id === undefined) {
      this.onmessage?.(message, extra);
      return;
    }

    if ('error' in message) {
      const code = isRecord(message.error) && Number.isSafeInteger(message.error.code)
        ? message.error.code
        : 'unknown';
      this.settle(id, new Error(`MCP task request failed with protocol error ${code}`), undefined, true);
    } else {
      this.settle(id, undefined, message.result, true);
    }
  }

  private settle(
    id: string,
    error: Error | undefined,
    value: unknown,
    abortRequest: boolean,
  ): void {
    const request = this.pending.get(id);
    if (request === undefined) {
      return;
    }
    this.pending.delete(id);
    clearTimeout(request.timer);
    if (request.onCallerAbort !== undefined) {
      request.callerSignal?.removeEventListener('abort', request.onCallerAbort);
    }
    if (abortRequest && !request.requestController.signal.aborted) {
      request.requestController.abort(error);
    }
    if (error !== undefined) {
      request.reject(error);
      return;
    }
    const parsed = request.schema.safeParse(value);
    if (!parsed.success) {
      request.reject(new Error(`${request.label} response was invalid`));
      return;
    }
    request.resolve(parsed.data);
  }

  private requestTask<T>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: z.ZodType<T>,
    options: { signal?: AbortSignal; routingName?: string } = {},
  ): Promise<T> {
    const negotiation = this.negotiation;
    const connectionTimeoutMs = this.connectionTimeoutMs;
    if (this.closed || negotiation === undefined || connectionTimeoutMs === undefined) {
      return Promise.reject(new Error('MCP task request ended because the connection closed'));
    }
    if (options.signal?.aborted === true) {
      return Promise.reject(options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('MCP task request aborted'));
    }

    const id = `${TASK_REQUEST_ID_PREFIX}${this.nextId++}`;
    return new Promise<T>((resolve, reject) => {
      const requestController = new AbortController();
      const onCallerAbort = options.signal === undefined
        ? undefined
        : () => this.settle(
            id,
            options.signal?.reason instanceof Error
              ? options.signal.reason
              : new Error('MCP task request aborted'),
            undefined,
            true,
          );
      const timer = setTimeout(() => {
        this.settle(
          id,
          new Error(`MCP task request timed out after ${connectionTimeoutMs} ms`),
          undefined,
          true,
        );
      }, connectionTimeoutMs);
      timer.unref();
      this.pending.set(id, {
        label: method === 'tools/call'
          ? 'MCP task handle'
          : method === 'tasks/get'
            ? 'MCP task status'
            : method === 'tasks/update'
              ? 'MCP task update'
              : 'MCP task cancellation',
        schema: resultSchema as z.ZodType<unknown>,
        resolve: (value) => resolve(value as T),
        reject,
        callerSignal: options.signal,
        onCallerAbort,
        requestController,
        timer,
      });
      options.signal?.addEventListener('abort', onCallerAbort!, { once: true });

      const meta = {
        ...taskEnvelope(negotiation),
        ...(isRecord(params._meta) ? params._meta : {}),
      };
      const outboundParams = routedParams({ ...params, _meta: meta }, options.routingName);
      const message = { jsonrpc: '2.0' as const, id, method, params: outboundParams };
      void this.inner.send(message, {
        requestSignal: requestController.signal,
        onRequestStreamEnd: () => this.settle(
          id,
          new Error('MCP task request stream ended before a response'),
          undefined,
          false,
        ),
      }).catch(() => {
        this.settle(id, new Error('MCP task request could not be sent'), undefined, true);
      });
    });
  }
}

export function createTaskTransportOwner(transport: Transport): TaskTransportOwner {
  return new OwnedTaskTransport(transport);
}

function safeObject(value: unknown, label: string): Record<string, JsonValue> {
  const parsed = TaskJsonObjectSchema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError(`${label} must be a JSON object`);
  }
  return parsed.data;
}

function safeTaskId(taskId: string): string {
  const parsed = z.string().min(1).safeParse(taskId);
  if (!parsed.success) {
    throw new TypeError('taskId must not be empty');
  }
  return parsed.data;
}

function pollInterval(value: number | undefined): number {
  if (!Number.isSafeInteger(value) || value === undefined || value <= 0) {
    return DEFAULT_POLL_INTERVAL_MS;
  }
  return Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, value));
}

function terminalOrPaused(status: TaskStatus): boolean {
  return status === 'input_required'
    || status === 'completed'
    || status === 'cancelled'
    || status === 'failed';
}

function waitDelay(durationMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, durationMs);
    timer.unref();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function waitSignal(options: WaitForTaskOptions): {
  signal: AbortSignal;
  cleanup(): void;
} {
  const controller = new AbortController();
  const onAbort = () => controller.abort(new Error('MCP task wait aborted'));
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted === true) {
    onAbort();
  }

  let deadline: NodeJS.Timeout | undefined;
  if (options.deadlineMs !== undefined) {
    if (!Number.isSafeInteger(options.deadlineMs) || options.deadlineMs <= 0) {
      options.signal?.removeEventListener('abort', onAbort);
      throw new TypeError('deadlineMs must be a positive integer');
    }
    deadline = setTimeout(() => {
      controller.abort(new Error('MCP task wait deadline exceeded'));
    }, options.deadlineMs);
    deadline.unref();
  }

  return {
    signal: controller.signal,
    cleanup() {
      options.signal?.removeEventListener('abort', onAbort);
      if (deadline !== undefined) {
        clearTimeout(deadline);
      }
    },
  };
}

export function createTaskClient(connection: TaskConnection): TaskClient {
  if (
    connection.negotiation.protocolVersion !== '2026-07-28'
    || !isTasksExtensionAdvertised(connection.client)
  ) {
    throw new UnsupportedTaskCapabilityError();
  }

  const requester = connection.taskTransport.createTaskRequester(
    connection.negotiation,
    connection.timeoutMs,
  );

  const getTask = async (taskId: string, signal?: AbortSignal): Promise<TaskState> => {
    connection.ensureOpen();
    const params = GetTaskParamsSchema.parse({ taskId: safeTaskId(taskId) });
    return requester.request(
      'tasks/get',
      params,
      GetTaskResultSchema,
      {
        signal,
          routingName: connection.transport === 'streamable-http' ? taskId : undefined,
      },
    );
  };

  return {
    async startTask(name, args = {}) {
      connection.ensureOpen();
      if (name.length === 0) {
        throw new TypeError('Task tool name must not be empty');
      }
      const safeArgs = safeObject(args, 'Task tool arguments');
      return requester.request(
        'tools/call',
        { name, arguments: safeArgs },
        TaskHandleSchema,
      );
    },
    getTask,
    async updateTask(taskId, inputResponses) {
      connection.ensureOpen();
      const params = UpdateTaskParamsSchema.parse({
        taskId: safeTaskId(taskId),
        inputResponses: safeObject(inputResponses, 'Task input responses'),
      });
      await requester.request(
        'tasks/update',
        params,
        UpdateTaskResultSchema,
        { routingName: connection.transport === 'streamable-http' ? taskId : undefined },
      );
    },
    async cancelTask(taskId) {
      connection.ensureOpen();
      const params = CancelTaskParamsSchema.parse({ taskId: safeTaskId(taskId) });
      await requester.request(
        'tasks/cancel',
        params,
        CancelTaskResultSchema,
        { routingName: connection.transport === 'streamable-http' ? taskId : undefined },
      );
    },
    async waitForTask(taskId, options = {}) {
      connection.ensureOpen();
      const waiting = waitSignal(options);
      try {
        while (true) {
          const state = await getTask(taskId, waiting.signal);
          if (terminalOrPaused(state.status)) {
            return state;
          }
          await waitDelay(pollInterval(state.pollIntervalMs), waiting.signal);
        }
      } finally {
        waiting.cleanup();
      }
    },
  };
}
