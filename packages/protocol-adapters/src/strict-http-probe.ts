import { Agent, fetch as undiciFetch } from 'undici';
import type { StreamableHttpServerConfig } from './config.js';
import { classifyModernDiscoveryResponse } from './negotiation.js';

const DISCOVERY_REQUEST_ID = 1;

export type StrictHttpDiscoveryVerdict =
  | { readonly kind: 'legacy' }
  | { readonly kind: 'modern'; readonly discover: Record<string, unknown> };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function modernDiscoverResult(response: unknown): Record<string, unknown> | undefined {
  if (!isObject(response) || response.jsonrpc !== '2.0' || response.id !== DISCOVERY_REQUEST_ID) {
    return undefined;
  }
  const result = response.result;
  if (!isObject(result) || !Array.isArray(result.supportedVersions) || !isObject(result.capabilities)) {
    return undefined;
  }
  if (!result.supportedVersions.every((version) => typeof version === 'string')
    || !result.supportedVersions.includes('2026-07-28')) {
    return undefined;
  }
  return result;
}

function requestBody(): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: DISCOVERY_REQUEST_ID,
    method: 'server/discover',
    params: {
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': {
          name: 'agent-contract-lab',
          version: '0.1.0',
        },
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  });
}

export async function probeHttpServer(
  config: StreamableHttpServerConfig,
  timeoutMs: number,
  tlsCa?: string,
): Promise<StrictHttpDiscoveryVerdict> {
  const agent = tlsCa === undefined
    ? undefined
    : new Agent({ connect: { ca: tlsCa } });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref();
  try {
    const response = await undiciFetch(config.url, {
      method: 'POST',
      headers: {
        ...config.headers,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'server/discover',
      },
      body: requestBody(),
      signal: controller.signal,
      ...(agent === undefined ? {} : { dispatcher: agent }),
    });
    if (!response.ok) {
      throw new Error('MCP modern discovery probe received HTTP ' + response.status);
    }
    const payload: unknown = await response.json();
    if (classifyModernDiscoveryResponse(DISCOVERY_REQUEST_ID, payload) === 'legacy') {
      return { kind: 'legacy' };
    }
    const discover = modernDiscoverResult(payload);
    if (discover === undefined) {
      throw new Error('MCP modern discovery probe returned an unsupported response');
    }
    return { kind: 'modern', discover };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const causeMessage = error instanceof Error && error.cause instanceof Error
      ? ': ' + error.cause.message
      : '';
    throw new Error('MCP modern discovery probe failed: ' + message + causeMessage, { cause: error });
  } finally {
    clearTimeout(timeout);
    await agent?.close();
  }
}
