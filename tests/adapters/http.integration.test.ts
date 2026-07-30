import { describe, expect, test } from 'vitest';
import { connectServer, type TaskClient } from '@acl/protocol-adapters';
import { startHttpsMcpServer } from '../../packages/protocol-adapters/test-helpers/https-server.js';

function tasksFor(adapter: Awaited<ReturnType<typeof connectServer>>): TaskClient {
  const tasks = adapter.tasks;
  expect(tasks, 'modern task-enabled connections expose a task client').toBeDefined();
  return tasks!;
}

async function waitForRecordedValue(values: () => string[], value: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!values().includes(value)) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for fixture event ${value}; observed ${JSON.stringify(values())}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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
        await expect(tasks.startTask('task_immediate', { invoiceId: 'inv-7' }))
          .resolves.toMatchObject({ taskId: 'https-immediate', status: 'completed' });
        await expect(tasks.startTask('task_input', { invoiceId: 'inv-7' }))
          .resolves.toMatchObject({ taskId: 'https-input', status: 'working' });
        await expect(tasks.waitForTask('https-input')).resolves.toMatchObject({
          status: 'input_required',
          inputRequests: { approval: expect.any(Object) },
        });
        expect(server.taskRequests).toEqual([{
          method: 'tasks/get', taskName: 'https-input', params: { taskId: 'https-input' },
        }]);
        await expect(tasks.updateTask('https-input', {
          approval: { action: 'accept', content: { approved: true } },
        })).resolves.toBeUndefined();
        expect(server.taskRequests).toContainEqual({
          method: 'tasks/update',
          taskName: 'https-input',
          params: { taskId: 'https-input', inputResponses: { approval: { action: 'accept', content: { approved: true } } } },
        });
        await expect(tasks.cancelTask('https-working')).resolves.toBeUndefined();
        expect(server.taskRequests).toContainEqual({
          method: 'tasks/cancel', taskName: 'https-working', params: { taskId: 'https-working' },
        });
        await expect(tasks.getTask('https-working')).resolves.toMatchObject({ status: 'cancelled' });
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

  test('rejects malformed HTTPS task responses and bounds never-terminal polling', async () => {
    const server = await startHttpsMcpServer({ modernDiscovery: true, tasks: true });
    try {
      const adapter = await connectServer({ transport: 'streamable-http', url: server.url }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      try {
        const tasks = tasksFor(adapter);
        await expect(tasks.startTask('task_malformed')).rejects.toThrow(/task/i);
        await expect(tasks.getTask('https-malformed')).rejects.toThrow(/task.*status|status.*task/i);
        await expect(tasks.waitForTask('https-never', { deadlineMs: 20 })).rejects.toThrow(/deadline|timed out/i);
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });

  test('cancels in-flight task streams on caller abort and local timeout while SDK traffic continues', async () => {
    const server = await startHttpsMcpServer({ modernDiscovery: true, tasks: true });
    try {
      const adapter = await connectServer({ transport: 'streamable-http', url: server.url }, {
        timeoutMs: 300,
        tlsCa: server.ca,
      });
      try {
        const tasks = tasksFor(adapter);
        const controller = new AbortController();
        const aborted = tasks.waitForTask('https-stream-abort', { signal: controller.signal });
        await Promise.race([
          waitForRecordedValue(() => server.taskStreamSnapshot().opened, 'https-stream-abort'),
          aborted.then(() => { throw new Error('Task stream unexpectedly completed'); }),
        ]);

        await expect(adapter.discoverTools()).resolves.toEqual([]);
        controller.abort(new Error('caller cancelled task stream'));
        await expect(aborted).rejects.toThrow(/abort|cancel/i);
        await waitForRecordedValue(() => server.taskStreamSnapshot().closed, 'https-stream-abort');

        const timedOut = tasks.getTask('https-stream-timeout');
        await Promise.race([
          waitForRecordedValue(() => server.taskStreamSnapshot().opened, 'https-stream-timeout'),
          timedOut.then(() => { throw new Error('Task stream unexpectedly completed'); }),
        ]);
        await expect(timedOut).rejects.toThrow(/timed out/i);
        await waitForRecordedValue(() => server.taskStreamSnapshot().closed, 'https-stream-timeout');
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });

  test('closing the adapter aborts and drains a pending HTTP task stream', async () => {
    const server = await startHttpsMcpServer({ modernDiscovery: true, tasks: true });
    try {
      const adapter = await connectServer({ transport: 'streamable-http', url: server.url }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      const pending = tasksFor(adapter).getTask('https-stream-close');
      void pending.catch(() => undefined);
      await Promise.race([
        waitForRecordedValue(() => server.taskStreamSnapshot().opened, 'https-stream-close'),
        pending.then(() => { throw new Error('Task stream unexpectedly completed'); }),
      ]);

      await adapter.close();
      await expect(pending).rejects.toThrow(/closed/i);
      await waitForRecordedValue(() => server.taskStreamSnapshot().closed, 'https-stream-close');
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
        expect(adapter.tasks).toBeUndefined();
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });
});
