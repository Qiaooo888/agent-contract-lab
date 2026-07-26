import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Agent, fetch as undiciFetch } from 'undici';
import type { StreamableHttpServerConfig } from './config.js';

function errorDetails(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  while (current instanceof Error) {
    const code = 'code' in current && typeof current.code === 'string' ? ` (${current.code})` : '';
    messages.push(`${current.message}${code}`);
    current = current.cause;
  }
  return messages.length > 0 ? messages.join(': ') : String(error);
}

export interface HttpConnection {
  readonly client: Client;
  readonly sourceProtocolVersion: string;
  run<T>(operation: Promise<T>, label: string): Promise<T>;
  close(): Promise<void>;
}

export async function connectHttp(
  config: StreamableHttpServerConfig,
  timeoutMs: number,
  tlsCa?: string,
): Promise<HttpConnection> {
  const agent = tlsCa === undefined
    ? undefined
    : new Agent({ connect: { ca: tlsCa } });
  const transport = new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers: config.headers },
    ...(agent === undefined
      ? {}
      : {
          fetch: (input, init) => undiciFetch(
            input as unknown as Parameters<typeof undiciFetch>[0],
            {
              ...(init as unknown as Parameters<typeof undiciFetch>[1]),
              dispatcher: agent,
            },
          ) as unknown as Promise<Response>,
        }),
  });
  const client = new Client({ name: 'agent-contract-lab', version: '0.1.0' });

  const run = async <T>(operation: Promise<T>, label: string): Promise<T> => {
    let timeout: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error(`${label} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      timeout.unref();
    });
    try {
      return await Promise.race([operation, deadline]);
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw new Error(`${label} failed: ${errorDetails(error)}`, { cause: error });
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  };

  try {
    await run(client.connect(transport), 'MCP Streamable HTTP connection');
  } catch (error) {
    await agent?.close();
    throw error;
  }

  return {
    client,
    sourceProtocolVersion: transport.protocolVersion ?? '2025-11-25',
    run,
    async close() {
      await client.close();
      await agent?.close();
    },
  };
}
