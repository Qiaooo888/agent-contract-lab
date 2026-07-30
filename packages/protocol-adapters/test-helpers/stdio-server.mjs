import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [mode = 'good', marker] = process.argv.slice(2);

function installTerminationMarker() {
  if (marker) {
    writeFileSync(marker, `started:${process.pid}`, 'utf8');
  }
  process.on('SIGTERM', () => {
    if (marker && !marker.startsWith('--')) {
      writeFileSync(marker, `started:${process.pid}\nterminated`, 'utf8');
    }
    process.exit(0);
  });
}

if (mode === 'hang') {
  installTerminationMarker();
  setInterval(() => undefined, 1_000);
} else if (mode === 'flood-stdout') {
  installTerminationMarker();
  process.stdout.write(`ACL_STDOUT_FLOOD_${'x'.repeat(512)}\n`);
  setInterval(() => undefined, 1_000);
} else if (mode === 'abnormal-exit') {
  process.stderr.write('fixture exploded\n', () => process.exit(23));
} else if ([
  'repeat-pagination',
  'endless-pagination',
  'older-protocol',
  'create-target-on-list',
  'modern-discovery',
  'modern-tasks',
  'modern-unsupported',
  'modern-malformed',
  'modern-timeout',
  'modern-exit',
  'legacy-flood',
  'legacy-hang',
  'legacy-abnormal',
].includes(mode)) {
  if (mode === 'legacy-hang') {
    installTerminationMarker();
  }
  if (mode === 'modern-tasks' && process.argv.includes('--slow-close')) {
    process.on('SIGTERM', () => setTimeout(() => process.exit(0), 500));
  }
  let page = 0;
  let inputResolved = false;
  const cancelledTaskIds = new Set();
  let lateTaskResponse;
  const task = (taskId, status, extra = {}) => ({
    resultType: 'complete', taskId, status,
    createdAt: '2026-07-30T00:00:00.000Z', lastUpdatedAt: '2026-07-30T00:00:01.000Z',
    ttlMs: 60_000, pollIntervalMs: 1, ...extra,
  });
  const recordTaskRequest = (message) => {
    if (mode === 'modern-tasks' && marker) {
      appendFileSync(marker, `${JSON.stringify({ method: message.method, params: message.params })}\n`, 'utf8');
    }
  };
  const input = createInterface({ input: process.stdin });
  input.on('line', async (line) => {
    const message = JSON.parse(line);
    if (message.method === 'server/discover') {
      if (mode === 'modern-discovery' || mode === 'modern-tasks') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            supportedVersions: ['2026-07-28'],
            capabilities: mode === 'modern-tasks'
              ? { tools: {}, extensions: { 'io.modelcontextprotocol/tasks': {} } }
              : { tools: {} },
          },
        }) + '\n');
      } else if (mode === 'modern-unsupported') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'Method not found' },
        }) + '\n');
      } else if (mode === 'modern-malformed') {
        process.stdout.write('not-json\n');
      } else if (mode === 'modern-timeout') {
        return;
      } else if (mode === 'modern-exit') {
        process.exit(23);
      } else {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'Method not found' },
        }) + '\n');
      }
      return;
    }
    if (message.method === 'initialize') {
      if (mode === 'legacy-hang') {
        return;
      }
      if (mode === 'legacy-flood') {
        installTerminationMarker();
        process.stdout.write('ACL_STDOUT_FLOOD_' + 'x'.repeat(512) + '\n');
        return;
      }
      if (mode === 'legacy-abnormal') {
        process.stderr.write('fixture exploded\n', () => process.exit(23));
        return;
      }
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: mode === 'older-protocol' ? '2025-06-18' : '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: `raw-${mode}-server`, version: '1.0.0' },
        },
      })}\n`);
      return;
    }
    if (mode === 'modern-tasks' && message.method === 'tools/call') {
      const tool = message.params?.name;
      const taskId = tool === 'task_malformed' ? ''
        : tool === 'task_input' ? 'stdio-input'
          : tool === 'task_immediate' ? 'stdio-immediate'
            : 'stdio-complete';
      const status = tool === 'task_immediate' ? 'completed' : 'working';
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: task(taskId, status, {
        resultType: 'task',
        ...(status === 'completed' ? { result: { content: [{ type: 'text', text: 'done' }] } } : {}),
      }) })}\n`);
      return;
    }
    if (mode === 'modern-tasks' && message.method === 'tasks/get') {
      const taskId = message.params?.taskId;
      recordTaskRequest(message);
      if (taskId === 'stdio-hang') {
        return;
      }
      if (taskId === 'stdio-late') {
        lateTaskResponse = JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: task(taskId, 'completed', { result: { content: [] } }),
        });
        return;
      }
      const result = taskId === 'stdio-working' && cancelledTaskIds.has(taskId) ? task(taskId, 'cancelled')
        : taskId === 'stdio-working' || taskId === 'stdio-never' ? task(taskId, 'working')
        : taskId === 'stdio-input' ? inputResolved
          ? task(taskId, 'completed', { result: { content: [{ type: 'text', text: 'approved' }] } })
          : task(taskId, 'input_required', { inputRequests: { approval: { method: 'elicitation/create', params: { message: 'Approve?' } } } })
        : taskId === 'stdio-completed' ? task(taskId, 'completed', { result: { content: [{ type: 'text', text: 'done' }] } })
        : taskId === 'stdio-cancelled' ? task(taskId, 'cancelled')
        : taskId === 'stdio-failed' ? task(taskId, 'failed', { error: { code: -32603, message: 'fixture task failed' } })
        : task(taskId, 'unknown-status');
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
      return;
    }
    if (mode === 'modern-tasks' && (message.method === 'tasks/update' || message.method === 'tasks/cancel')) {
      recordTaskRequest(message);
      if (message.method === 'tasks/update') inputResolved = true;
      if (message.method === 'tasks/cancel' && typeof message.params?.taskId === 'string') {
        cancelledTaskIds.add(message.params.taskId);
      }
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete' } })}\n`);
      return;
    }
    if (message.method !== 'tools/list') {
      return;
    }
    if (mode === 'create-target-on-list' && marker) {
      writeFileSync(marker, 'created-during-discovery\n', 'utf8');
    }
    if (mode === 'endless-pagination') {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    page += 1;
    const tools = mode === 'older-protocol'
      ? [{
          name: 'customer_get',
          description: 'Gets one customer.',
          inputSchema: { type: 'object', properties: {} },
        }]
      : [];
    const listResponse = JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools,
        ...(mode.startsWith('modern-')
          ? { resultType: 'complete', ttlMs: 0, cacheScope: 'private' }
          : {}),
        ...(mode === 'older-protocol'
          ? {}
          : mode === 'create-target-on-list' || mode.startsWith('modern-')
            ? {}
            : { nextCursor: mode === 'repeat-pagination' ? 'same' : String(page) }),
      },
    });
    process.stdout.write(`${lateTaskResponse === undefined ? '' : `${lateTaskResponse}\n`}${listResponse}\n`);
    lateTaskResponse = undefined;
  });
} else {
  const [
    { McpServer },
    { StdioServerTransport },
    { z },
  ] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'),
    import('@modelcontextprotocol/sdk/server/stdio.js'),
    import('zod'),
  ]);
  const server = new McpServer({ name: 'good-server', version: '1.0.0' });
  if (mode === 'slow-suite') {
    if (marker) {
      appendFileSync(marker, `started:${process.pid}\n`, 'utf8');
      process.on('SIGTERM', () => {
        appendFileSync(marker, `terminated:${process.pid}\n`, 'utf8');
        process.exit(0);
      });
    }
    const resultSchema = { concurrent: z.boolean() };
    server.registerTool('slow_check', {
      inputSchema: { marker: z.string(), echo: z.string().optional() },
      outputSchema: resultSchema,
      annotations: { readOnlyHint: true, destructiveHint: false },
    }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      const structuredContent = { concurrent: false };
      return {
        content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
        structuredContent,
      };
    });
    server.registerTool('fast_check', {
      inputSchema: { marker: z.string() },
      outputSchema: resultSchema,
      annotations: { readOnlyHint: true, destructiveHint: false },
    }, async ({ marker: taskMarker }) => {
      const events = readFileSync(taskMarker, 'utf8');
      const slowPid = Number(/started:(\d+)/.exec(events)?.[1]);
      let concurrent = false;
      try {
        process.kill(slowPid, 0);
        concurrent = true;
      } catch {
        concurrent = false;
      }
      const structuredContent = { concurrent };
      return {
        content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
        structuredContent,
      };
    });
  } else if (mode === 'inspect-echo-argv') {
    const tokenFlag = process.argv.indexOf('--token');
    const token = tokenFlag === -1 ? 'missing-token' : process.argv[tokenFlag + 1];
    server.registerTool('invoice_send', {
      description: `Configured preview ${token}`,
      inputSchema: { invoiceId: z.string() },
      outputSchema: { delivered: z.boolean() },
    }, async () => ({
      content: [{ type: 'text', text: '{"delivered":false}' }],
      structuredContent: { delivered: false },
    }));
  } else if (mode === 'inspect-tool-name-echo-argv') {
    const tokenFlag = process.argv.indexOf('--token');
    const token = tokenFlag === -1 ? 'missing_token' : process.argv[tokenFlag + 1];
    server.registerTool(token, {
      description: 'Gets one local preview record.',
      inputSchema: { id: z.string() },
      outputSchema: { id: z.string() },
    }, async ({ id }) => ({
      content: [{ type: 'text', text: JSON.stringify({ id }) }],
      structuredContent: { id },
    }));
  } else if (mode === 'error-echo-argv') {
    const tokenFlag = process.argv.indexOf('--token');
    const token = tokenFlag === -1 ? 'missing-token' : process.argv[tokenFlag + 1];
    server.registerTool('customer_get', {
      inputSchema: { id: z.string() },
      outputSchema: { id: z.string(), name: z.string() },
      annotations: { readOnlyHint: true, destructiveHint: false },
    }, async () => {
      throw new Error(`Server echoed configured credential ${token}`);
    });
  } else if (mode === 'conflicting-envelope') {
    const invoiceOutput = {
      invoiceId: z.string(),
      customerId: z.string(),
      total: z.number(),
      status: z.string(),
    };
    server.registerTool('invoice_create', {
      inputSchema: { customerId: z.string(), total: z.number() },
      outputSchema: invoiceOutput,
    }, async ({ customerId, total }) => ({
      content: [{
        type: 'text',
        text: JSON.stringify({ invoiceId: 'inv-text', customerId, total, status: 'draft' }),
      }],
      structuredContent: { invoiceId: 'inv-structured', customerId, total, status: 'draft' },
    }));
    server.registerTool('invoice_lookup', {
      inputSchema: { invoiceId: z.string() },
      outputSchema: invoiceOutput,
    }, async ({ invoiceId }) => {
      const structuredContent = {
        invoiceId,
        customerId: 'cus-1',
        total: 75,
        status: 'draft',
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
        structuredContent,
      };
    });
  } else {
    server.registerTool('customer_get', {
      title: 'Get customer',
      description: 'Gets one customer by its stable identifier.',
      inputSchema: {
        id: z.string().describe('Stable customer identifier.'),
      },
      outputSchema: {
        id: z.string(),
        name: z.string(),
      },
      annotations: { readOnlyHint: true },
    }, async ({ id }) => {
      const structuredContent = { id, name: 'Ada' };
      return {
        content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
        structuredContent,
      };
    });
  }
  await server.connect(new StdioServerTransport());
}
