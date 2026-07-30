import { createServer } from 'node:https';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { generate } from 'selfsigned';
import { z } from 'zod';

function createFixtureServer(toolError?: string): McpServer {
  const server = new McpServer({ name: 'good-https-server', version: '1.0.0' });
  server.registerTool('customer_get', {
    title: 'Get customer',
    description: 'Gets one customer by its stable identifier.',
    inputSchema: {
      id: z.string().describe('Stable customer identifier.'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    if (toolError !== undefined) throw new Error(toolError);
    const structuredContent = { id, name: 'Grace' };
    return {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
    };
  });
  return server;
}

export async function startHttpsMcpServer(options: {
  echoAuthorization?: boolean;
  echoHeader?: string;
  modernDiscovery?: boolean;
  tasks?: boolean;
  strictLegacyDiscovery?: boolean;
} = {}): Promise<{
  url: string;
  ca: string;
  close(): Promise<void>;
}> {
  const certificate = generate(
    [{ name: 'commonName', value: 'localhost' }],
    {
      algorithm: 'sha256',
      days: 1,
      keySize: 2048,
      extensions: [
        { name: 'basicConstraints', cA: true },
        {
          name: 'subjectAltName',
          altNames: [
            { type: 2, value: 'localhost' },
            { type: 7, ip: '127.0.0.1' },
          ],
        },
      ],
    },
  );
  const server = createServer({
    key: certificate.private,
    cert: certificate.cert,
  }, async (request, response) => {
    if (request.url !== '/mcp' || request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    if (options.modernDiscovery === true) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(200, { 'content-type': 'application/json' });
      if (message.method === 'server/discover') {
        response.end(JSON.stringify({
          jsonrpc: '2.0', id: message.id,
          result: {
            supportedVersions: ['2026-07-28'],
            capabilities: options.tasks === true
              ? { tools: {}, extensions: { 'io.modelcontextprotocol/tasks': {} } }
              : { tools: {} },
          },
        }));
        return;
      }
      if (message.method === 'tools/list') {
        response.end(JSON.stringify({
          jsonrpc: '2.0', id: message.id,
          result: { tools: [], resultType: 'complete', ttlMs: 0, cacheScope: 'private' },
        }));
        return;
      }
      response.end(JSON.stringify({
        jsonrpc: '2.0', id: message.id,
        error: { code: -32601, message: 'Method not found' },
      }));
      return;
    }
    if (options.strictLegacyDiscovery !== false && request.headers['mcp-method'] === 'server/discover') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: 'Method not found' },
      }));
      return;
    }

    const echoedHeader = options.echoHeader === undefined
      ? undefined
      : request.headers[options.echoHeader];
    const authorization = request.headers.authorization;
    const toolError = options.echoAuthorization
      ? `Server echoed configured credential ${authorization ?? 'missing-authorization'}`
      : options.echoHeader === undefined
        ? undefined
        : `Server echoed configured credential ${echoedHeader ?? 'missing-header'}`;
    const mcpServer = createFixtureServer(toolError);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.once('close', () => {
      void transport.close();
      void mcpServer.close();
    });
    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: 'Internal fixture error' },
        }));
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('HTTPS fixture did not bind a TCP port');
  }

  return {
    url: `https://localhost:${address.port}/mcp`,
    ca: certificate.cert,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
