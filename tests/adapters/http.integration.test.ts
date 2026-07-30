import { describe, expect, test } from 'vitest';
import { connectServer } from '@acl/protocol-adapters';
import { startHttpsMcpServer } from '../../packages/protocol-adapters/test-helpers/https-server.js';

interface TaskState {
  taskId: string;
  status: 'working' | 'input_required' | 'completed' | 'cancelled' | 'failed';
  inputRequests?: Record<string, unknown>;
}

interface TaskClient {
  startTask(name: string, args?: Record<string, unknown>): Promise<TaskState>;
  getTask(taskId: string): Promise<TaskState>;
  updateTask(taskId: string, inputResponses: Record<string, unknown>): Promise<void>;
  cancelTask(taskId: string): Promise<void>;
  waitForTask(taskId: string, options?: { signal?: AbortSignal; deadlineMs?: number }): Promise<TaskState>;
}

function tasksFor(adapter: Awaited<ReturnType<typeof connectServer>>): TaskClient {
  const tasks = (adapter as unknown as { tasks?: TaskClient }).tasks;
  expect(tasks, 'modern task-enabled connections expose a task client').toBeDefined();
  return tasks!;
}

describe('Streamable HTTP protocol adapter', () => {
  test('uses strict modern discovery before connecting to a modern HTTPS server', async () => {
    const server = await startHttpsMcpServer({ modernDiscovery: true });
    try {
      const adapter = await connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      try {
        await expect(adapter.discoverTools()).resolves.toEqual([]);
        expect(adapter.negotiation).toEqual({
          protocolVersion: '2026-07-28',
          connectionMode: 'modern-discovery',
        });
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });

  test('discovers normalized tools over HTTPS with an explicitly trusted test CA', async () => {
    const server = await startHttpsMcpServer({ strictLegacyDiscovery: true });
    try {
      const adapter = await connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      try {
        const tools = await adapter.discoverTools();
        expect(tools).toHaveLength(1);
        expect(tools[0]).toMatchObject({
          name: 'customer_get',
          transport: 'streamable-http',
          serverIdentifier: 'good-https-server',
          sourceProtocolVersion: '2025-11-25',
          annotations: { readOnlyHint: true },
        });
        expect(adapter.negotiation).toEqual({
          protocolVersion: '2025-11-25',
          connectionMode: 'legacy-fallback',
        });
        await expect(adapter.callTool('customer_get', { id: 'cus-9' })).resolves.toEqual({
          id: 'cus-9',
          name: 'Grace',
        });
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });

  test('does not silently disable TLS certificate verification', async () => {
    const server = await startHttpsMcpServer({ strictLegacyDiscovery: false });
    try {
      await expect(connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
      })).rejects.toThrow(/certificate|self.signed/i);
    } finally {
      await server.close();
    }
  });

  test('fails closed when a legacy HTTP endpoint does not explicitly reject modern discovery', async () => {
    const server = await startHttpsMcpServer({ strictLegacyDiscovery: false });
    try {
      await expect(connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      })).rejects.toThrow(/modern discovery probe.*HTTP 400/i);
    } finally {
      await server.close();
    }
  });

  test('starts, updates, cancels, and waits for server-issued Tasks over HTTPS', async () => {
    const server = await startHttpsMcpServer({ modernDiscovery: true, tasks: true });
    try {
      const adapter = await connectServer({ transport: 'streamable-http', url: server.url }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      try {
        const tasks = tasksFor(adapter);
        await expect(tasks.startTask('task_input', { invoiceId: 'inv-7' }))
          .resolves.toMatchObject({ taskId: 'https-input', status: 'working' });
        await expect(tasks.waitForTask('https-input')).resolves.toMatchObject({
          status: 'input_required',
          inputRequests: { approval: expect.any(Object) },
        });
        expect(server.taskRequests).toEqual([]);
        await expect(tasks.updateTask('https-input', {
          approval: { action: 'accept', content: { approved: true } },
        })).resolves.toBeUndefined();
        expect(server.taskRequests).toContainEqual({
          method: 'tasks/update',
          params: { taskId: 'https-input', inputResponses: { approval: { action: 'accept', content: { approved: true } } } },
        });
        await expect(tasks.cancelTask('https-working')).resolves.toBeUndefined();
        expect(server.taskRequests).toContainEqual({ method: 'tasks/cancel', params: { taskId: 'https-working' } });
        await expect(tasks.waitForTask('https-completed')).resolves.toMatchObject({ status: 'completed' });
        await expect(tasks.waitForTask('https-cancelled')).resolves.toMatchObject({ status: 'cancelled' });
        await expect(tasks.waitForTask('https-failed')).resolves.toMatchObject({ status: 'failed' });
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });

  test('rejects Tasks when modern discovery omits the extension advertisement', async () => {
    const server = await startHttpsMcpServer({ modernDiscovery: true });
    try {
      const adapter = await connectServer({ transport: 'streamable-http', url: server.url }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      try {
        expect((adapter as unknown as { tasks?: unknown }).tasks).toBeUndefined();
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });
});
