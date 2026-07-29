import { access, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { connectServer } from '@acl/protocol-adapters';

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
});
