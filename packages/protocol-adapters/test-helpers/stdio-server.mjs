import { writeFileSync } from 'node:fs';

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
} else if (mode === 'flood-stderr') {
  installTerminationMarker();
  process.stderr.write('x'.repeat(512));
  setInterval(() => undefined, 1_000);
} else if (mode === 'abnormal-exit') {
  process.stderr.write('fixture exploded\n', () => process.exit(23));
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
  await server.connect(new StdioServerTransport());
}
