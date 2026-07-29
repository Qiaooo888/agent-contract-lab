import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Agent, fetch as undiciFetch } from 'undici';
import type { StreamableHttpServerConfig } from './config.js';
import { createProtocolNegotiationEvidence, type ProtocolNegotiationEvidence } from './negotiation.js';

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
  readonly negotiation: ProtocolNegotiationEvidence;
  readonly timeoutMs: number;
  run<T>(
    operation: Promise<T>,
    label: string,
    deadline?: { durationMs: number; message: string },
  ): Promise<T>;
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

  const run = async <T>(
    operation: Promise<T>,
    label: string,
    deadline?: { durationMs: number; message: string },
  ): Promise<T> => {
    const durationMs = deadline?.durationMs ?? timeoutMs;
    let timeout: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error(deadline?.message ?? `${label} timed out after ${durationMs} ms`));
      }, durationMs);
      timeout.unref();
    });
    try {
      return await Promise.race([operation, timeoutPromise]);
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
  const sourceProtocolVersion = client.getNegotiatedProtocolVersion();
  if (sourceProtocolVersion === undefined) {
    await client.close();
    await agent?.close();
    throw new Error('MCP Streamable HTTP server did not negotiate a protocol version');
  }

  return {
    client,
    sourceProtocolVersion,
    negotiation: createProtocolNegotiationEvidence(sourceProtocolVersion, 'legacy-initialize'),
    timeoutMs,
    run,
    async close() {
      await client.close();
      await agent?.close();
    },
  };
}
