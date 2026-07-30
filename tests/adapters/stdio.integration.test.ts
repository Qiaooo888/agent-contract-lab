import { access, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { connectServer, type TaskClient } from '@acl/protocol-adapters';
import { connectStdio } from '../../packages/protocol-adapters/src/stdio.js';
import { createTaskClient } from '../../packages/protocol-adapters/src/tasks.js';

const stdioServerPath = fileURLToPath(new URL(
  '../../packages/protocol-adapters/test-helpers/stdio-server.mjs',
  import.meta.url,
));

function stdioConfig(mode: string, ...extraArgs: string[]) {
  return {
    transport: 'stdio' as const,
    command: process.execPath,
    args: [stdioServerPath, mode, ...extraArgs],
  };
}

function tasksFor(adapter: Awaited<ReturnType<typeof connectServer>>): TaskClient {
  const tasks = adapter.tasks;
  expect(tasks, 'modern task-enabled connections expose a task client').toBeDefined();
  return tasks!;
}

async function waitForFile(path: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await access(path);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function expectRecordedProcessStopped(path: string): Promise<void> {
  await waitForFile(path);
  const marker = await readFile(path, 'utf8');
  const pid = Number(/started:(\d+)/.exec(marker)?.[1]);
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow();
}

describe('stdio protocol adapter', () => {
  test('uses strict modern discovery before connecting to a modern stdio server', async () => {
    const adapter = await connectServer(stdioConfig('modern-discovery'), { timeoutMs: 2_000 });
    try {
      const tools = await adapter.discoverTools();
      expect(tools).toHaveLength(0);
      expect(adapter.negotiation).toEqual({
        protocolVersion: '2026-07-28',
        connectionMode: 'modern-discovery',
      });
    } finally {
      await adapter.close();
    }
  });

  test('discovers tools with normalized serializable metadata', async () => {
    const adapter = await connectServer(stdioConfig('good'), { timeoutMs: 2_000 });
    try {
      const tools = await adapter.discoverTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]).toMatchObject({
        name: 'customer_get',
        title: 'Get customer',
        description: 'Gets one customer by its stable identifier.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Stable customer identifier.' },
          },
          required: ['id'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
          },
          required: ['id', 'name'],
        },
        annotations: { readOnlyHint: true },
        sourceProtocolVersion: '2025-11-25',
        transport: 'stdio',
        serverIdentifier: 'good-server',
      });
      expect(tools[0]?.contractHash).toMatch(/^[a-f0-9]{64}$/);
      expect(adapter.negotiation).toEqual({
        protocolVersion: '2025-11-25',
        connectionMode: 'legacy-fallback',
      });
      expect(JSON.parse(JSON.stringify(tools[0]))).toEqual(tools[0]);
    } finally {
      await adapter.close();
    }
  });

  test('calls a discovered tool without exposing SDK result types', async () => {
    const adapter = await connectServer(stdioConfig('good'), { timeoutMs: 2_000 });
    try {
      await expect(adapter.callTool('customer_get', { id: 'cus-7' })).resolves.toEqual({
        id: 'cus-7',
        name: 'Ada',
      });
    } finally {
      await adapter.close();
    }
  });

  test('fails closed at the protocol boundary when structured and text results conflict', async () => {
    const adapter = await connectServer(stdioConfig('conflicting-envelope'), { timeoutMs: 2_000 });
    try {
      await expect(adapter.callTool('invoice_create', { customerId: 'cus-1', total: 75 }))
        .rejects.toThrow(/conflicting MCP tool result content/i);
    } finally {
      await adapter.close();
    }
  });

  test('terminates a child that exceeds the configured timeout', async () => {
    const marker = join(tmpdir(), `acl-timeout-${process.pid}-${Date.now()}.txt`);
    await rm(marker, { force: true });

    await expect(connectServer(stdioConfig('legacy-hang', marker), {
      timeoutMs: 100,
    })).rejects.toThrow(/timed out.*100 ms/i);

    await expectRecordedProcessStopped(marker);
    await rm(marker, { force: true });
  });

  test('rejects stdout before an over-limit payload reaches the JSON parser', async () => {
    const marker = join(tmpdir(), `acl-output-${process.pid}-${Date.now()}.txt`);
    await rm(marker, { force: true });

    let parsedFlood = false;
    const originalParse = JSON.parse;
    const parseSpy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      if (typeof text === 'string' && text.startsWith('ACL_STDOUT_FLOOD_')) {
        parsedFlood = true;
      }
      return originalParse(text, reviver);
    });

    try {
    await expect(connectServer(stdioConfig('legacy-flood', marker), {
        timeoutMs: 2_000,
        maxOutputBytes: 128,
      })).rejects.toThrow(/output.*128 bytes/i);
    } finally {
      parseSpy.mockRestore();
    }

    expect(parsedFlood).toBe(false);
    await expectRecordedProcessStopped(marker);
    await rm(marker, { force: true });
  });

  test('rejects a repeated pagination cursor instead of looping forever', async () => {
    const adapter = await connectServer(stdioConfig('repeat-pagination'), { timeoutMs: 500 });
    try {
      await expect(adapter.discoverTools()).rejects.toThrow(/repeated.*cursor/i);
    } finally {
      await adapter.close();
    }
  });

  test('applies one total deadline to an endless sequence of distinct pages', async () => {
    const adapter = await connectServer(stdioConfig('endless-pagination'), { timeoutMs: 500 });
    try {
      const testGuard = new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('test guard expired')), 1_500);
        timer.unref();
      });
      await expect(Promise.race([adapter.discoverTools(), testGuard]))
        .rejects.toThrow(/tool discovery timed out after 500 ms/i);
    } finally {
      await adapter.close();
    }
  });

  test('records the protocol version actually negotiated with the server', async () => {
    const adapter = await connectServer(stdioConfig('older-protocol'), { timeoutMs: 2_000 });
    try {
      const tools = await adapter.discoverTools();
      expect(tools[0]?.sourceProtocolVersion).toBe('2025-06-18');
    } finally {
      await adapter.close();
    }
  });

  test('preserves stderr diagnostics and exit status from an abnormal child exit', async () => {
    await expect(connectServer(stdioConfig('legacy-abnormal'), {
      timeoutMs: 2_000,
      maxOutputBytes: 1_024,
    })).rejects.toThrow(/exit code 23.*fixture exploded/i);
  });

  test('starts a server-created task instead of manufacturing an identifier', async () => {
    const adapter = await connectServer(stdioConfig('modern-tasks'), { timeoutMs: 2_000 });
    try {
      await expect(tasksFor(adapter).startTask('task_complete', { customerId: 'cus-7' }))
        .resolves.toMatchObject({ taskId: 'stdio-complete', status: 'working' });
      await expect(tasksFor(adapter).startTask('task_immediate', { customerId: 'cus-7' }))
        .resolves.toMatchObject({ taskId: 'stdio-immediate', status: 'completed' });
    } finally {
      await adapter.close();
    }
  });

  test('reads every server-supported task state', async () => {
    const adapter = await connectServer(stdioConfig('modern-tasks'), { timeoutMs: 2_000 });
    try {
      const tasks = tasksFor(adapter);
      await expect(tasks.getTask('stdio-working')).resolves.toMatchObject({ status: 'working' });
      await expect(tasks.getTask('stdio-input')).resolves.toMatchObject({
        status: 'input_required',
        inputRequests: { approval: expect.any(Object) },
      });
      await expect(tasks.getTask('stdio-completed')).resolves.toMatchObject({
        status: 'completed', result: { content: expect.any(Array) },
      });
      await expect(tasks.getTask('stdio-cancelled')).resolves.toMatchObject({ status: 'cancelled' });
      await expect(tasks.getTask('stdio-failed')).resolves.toMatchObject({
        status: 'failed', error: { code: -32603, message: 'fixture task failed' },
      });
    } finally {
      await adapter.close();
    }
  });

  test('returns input_required without submitting input until the caller explicitly updates', async () => {
    const marker = join(tmpdir(), `acl-task-requests-${process.pid}-${Date.now()}.jsonl`);
    await rm(marker, { force: true });
    const adapter = await connectServer(stdioConfig('modern-tasks', marker), { timeoutMs: 2_000 });
    try {
      const tasks = tasksFor(adapter);
      await expect(tasks.waitForTask('stdio-input')).resolves.toMatchObject({
        status: 'input_required',
        inputRequests: { approval: expect.any(Object) },
      });
      await expect(readFile(marker, 'utf8')).resolves.not.toContain('"tasks/update"');
      await expect(tasks.updateTask('stdio-input', {
        approval: { action: 'accept', content: { approved: true } },
      })).resolves.toBeUndefined();
      await expect(readFile(marker, 'utf8')).resolves.toContain('"tasks/update"');
      await expect(tasks.getTask('stdio-input')).resolves.toMatchObject({ status: 'completed' });
    } finally {
      await adapter.close();
      await rm(marker, { force: true });
    }
  });

  test('acknowledges cancellation and stops polling on every terminal task state', async () => {
    const adapter = await connectServer(stdioConfig('modern-tasks'), { timeoutMs: 2_000 });
    try {
      const tasks = tasksFor(adapter);
      await expect(tasks.cancelTask('stdio-working')).resolves.toBeUndefined();
      await expect(tasks.getTask('stdio-working')).resolves.toMatchObject({ status: 'cancelled' });
      await expect(tasks.waitForTask('stdio-completed')).resolves.toMatchObject({ status: 'completed' });
      await expect(tasks.waitForTask('stdio-cancelled')).resolves.toMatchObject({ status: 'cancelled' });
      await expect(tasks.waitForTask('stdio-failed')).resolves.toMatchObject({ status: 'failed' });
    } finally {
      await adapter.close();
    }
  });

  test('rejects malformed server task handles and statuses', async () => {
    const adapter = await connectServer(stdioConfig('modern-tasks'), { timeoutMs: 2_000 });
    try {
      const tasks = tasksFor(adapter);
      await expect(tasks.startTask('task_malformed')).rejects.toThrow(/task/i);
      await expect(tasks.getTask('stdio-malformed')).rejects.toThrow(/task.*status|status.*task/i);
    } finally {
      await adapter.close();
    }
  });

  test('honors caller aborts and deadlines while waiting for a non-terminal task', async () => {
    const adapter = await connectServer(stdioConfig('modern-tasks'), { timeoutMs: 2_000 });
    try {
      const tasks = tasksFor(adapter);
      const controller = new AbortController();
      controller.abort(new Error('caller stopped waiting'));
      await expect(tasks.waitForTask('stdio-never', { signal: controller.signal }))
        .rejects.toThrow(/abort|caller stopped/i);
      await expect(tasks.waitForTask('stdio-never', { deadlineMs: 20 }))
        .rejects.toThrow(/deadline|timed out/i);
    } finally {
      await adapter.close();
    }
  });

  test('consumes a late reserved task reply while ordinary SDK traffic continues', async () => {
    const connection = await connectStdio(stdioConfig('modern-tasks'), 500);
    const protocolErrors: Error[] = [];
    connection.client.onerror = (error) => protocolErrors.push(error);
    let closed = false;
    const tasks = createTaskClient({
      ...connection,
      transport: 'stdio',
      ensureOpen() {
        if (closed) throw new Error('MCP adapter is closed');
      },
    });
    try {
      const pending = tasks.waitForTask('stdio-late', { deadlineMs: 20 });
      await expect(pending).rejects.toThrow(/deadline/i);
      await expect(connection.client.listTools({ cursor: '' })).resolves.toMatchObject({ tools: [] });
      expect(protocolErrors).toEqual([]);
    } finally {
      closed = true;
      connection.taskTransport.shutdownTaskRequests();
      await connection.close();
    }
  });

  test('closing the adapter immediately drains a pending stdio task request', async () => {
    const marker = join(tmpdir(), `acl-pending-task-${process.pid}-${Date.now()}.jsonl`);
    await rm(marker, { force: true });
    const adapter = await connectServer(stdioConfig('modern-tasks', marker, '--slow-close'), { timeoutMs: 2_000 });
    const pending = tasksFor(adapter).getTask('stdio-hang');
    void pending.catch(() => undefined);
    try {
      await waitForFile(marker);
      const closing = adapter.close();
      await Promise.race([
        expect(pending).rejects.toThrow(/closed/i),
        new Promise<never>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Pending stdio task was not drained before transport close')), 100);
          timer.unref();
        }),
      ]);
      await closing;
    } finally {
      await adapter.close();
      await rm(marker, { force: true });
    }
  });

  test('rejects task operations after legacy negotiation', async () => {
    const adapter = await connectServer(stdioConfig('good'), { timeoutMs: 2_000 });
    try {
      expect(adapter.tasks).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });
});
