import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [mode = 'good', marker] = process.argv.slice(2);

function installTerminationMarker() {
  if (marker) {
    writeFileSync(marker, `started:${process.pid}`, 'utf8');
  }
  process.on('SIGTERM', () => {
    if (marker) {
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
} else if (['repeat-pagination', 'endless-pagination', 'older-protocol'].includes(mode)) {
  let page = 0;
  const input = createInterface({ input: process.stdin });
  input.on('line', async (line) => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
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
    if (message.method !== 'tools/list') {
      return;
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
    process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools,
        ...(mode === 'older-protocol'
          ? {}
          : { nextCursor: mode === 'repeat-pagination' ? 'same' : String(page) }),
      },
    })}\n`);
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
  if (mode === 'conflicting-envelope') {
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
