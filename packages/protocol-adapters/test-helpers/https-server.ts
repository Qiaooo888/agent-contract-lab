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
  taskRequests: Array<{ method: string; params: unknown }>;
  taskStreamSnapshot(): { opened: string[]; closed: string[] };
  close(): Promise<void>;
}> {
  const taskRequests: Array<{ method: string; params: unknown }> = [];
  const taskStreams = { opened: [] as string[], closed: [] as string[] };
  let inputResolved = false;
  const task = (taskId: string, status: string, extra: Record<string, unknown> = {}) => ({
    resultType: 'complete', taskId, status,
    createdAt: '2026-07-30T00:00:00.000Z', lastUpdatedAt: '2026-07-30T00:00:01.000Z',
    ttlMs: 60_000, pollIntervalMs: 1, ...extra,
  });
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
      const streamTaskId = message.method === 'tasks/get' ? message.params?.taskId : undefined;
      if (options.tasks === true && typeof streamTaskId === 'string' && streamTaskId.startsWith('https-stream-')) {
        taskStreams.opened.push(streamTaskId);
        response.once('close', () => taskStreams.closed.push(streamTaskId));
        response.writeHead(200, {
          'cache-control': 'no-cache',
          'content-type': 'text/event-stream',
        });
        response.write(': task stream open\n\n');
        return;
      }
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
      if (options.tasks === true && message.method === 'tools/call') {
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id,
          result: task(message.params?.name === 'task_input' ? 'https-input' : 'https-complete', 'working', { resultType: 'task' }),
        }));
        return;
      }
      if (
        options.tasks === true
        && typeof message.method === 'string'
        && message.method.startsWith('tasks/')
        && request.headers['mcp-name'] !== message.params?.taskId
      ) {
        response.end(JSON.stringify({
          jsonrpc: '2.0', id: message.id,
          error: { code: -32602, message: 'Missing task routing name' },
        }));
        return;
      }
      if (options.tasks === true && message.method === 'tasks/get') {
        const taskId = message.params?.taskId;
        const result = taskId === 'https-input' ? inputResolved
          ? task(taskId, 'completed', { result: { content: [{ type: 'text', text: 'approved' }] } })
          : task(taskId, 'input_required', { inputRequests: { approval: { method: 'elicitation/create', params: { message: 'Approve?' } } } })
          : taskId === 'https-completed' ? task(taskId, 'completed', { result: { content: [] } })
          : taskId === 'https-cancelled' ? task(taskId, 'cancelled')
          : taskId === 'https-failed' ? task(taskId, 'failed', { error: { code: -32603, message: 'fixture task failed' } })
          : task(taskId, 'working');
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
        return;
      }
      if (options.tasks === true && (message.method === 'tasks/update' || message.method === 'tasks/cancel')) {
        const { _meta: _requestEnvelope, ...taskParams } = message.params ?? {};
        taskRequests.push({ method: message.method, params: taskParams });
        if (message.method === 'tasks/update') inputResolved = true;
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete' } }));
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
    taskRequests,
    taskStreamSnapshot: () => ({
      opened: [...taskStreams.opened],
      closed: [...taskStreams.closed],
    }),
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
