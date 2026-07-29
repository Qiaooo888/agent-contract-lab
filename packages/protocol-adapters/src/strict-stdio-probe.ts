import { spawn } from 'node:child_process';
import type { StdioServerConfig } from './config.js';
import { classifyModernDiscoveryResponse } from './negotiation.js';

const DISCOVERY_REQUEST_ID = 1;
const MAX_PROBE_OUTPUT_BYTES = 64 * 1024;

export type StrictDiscoveryVerdict =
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

function probeRequest(): string {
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
  }) + '\n';
}

/**
 * Performs an intentionally narrow, disposable discovery probe. A response
 * has legacy meaning only when it is a matching JSON-RPC Method not found
 * error. Silence, exit, malformed JSON, and every other response fail closed.
 */
export async function probeStdioServer(
  config: StdioServerConfig,
  timeoutMs: number,
): Promise<StrictDiscoveryVerdict> {
  return new Promise<StrictDiscoveryVerdict>((resolve, reject) => {
    const child = spawn(config.command, config.args, {
      cwd: config.cwd,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let settled = false;
    let output = Buffer.alloc(0);
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.removeAllListeners();
      child.removeAllListeners();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }
      outcome();
    };
    const fail = (message: string) => settle(() => reject(new Error(message)));
    const timer = setTimeout(() => {
      fail('MCP modern discovery probe timed out after ' + timeoutMs + ' ms');
    }, timeoutMs);
    timer.unref();

    child.once('error', () => fail('MCP modern discovery probe could not start'));
    child.once('exit', () => fail('MCP modern discovery probe process exited before responding'));
    child.stdout.on('data', (chunk: Buffer) => {
      output = Buffer.concat([output, chunk]);
      if (output.byteLength > MAX_PROBE_OUTPUT_BYTES) {
        fail('MCP modern discovery probe exceeded ' + MAX_PROBE_OUTPUT_BYTES + ' bytes');
        return;
      }
      const newline = output.indexOf(0x0a);
      if (newline === -1) return;
      let response: unknown;
      try {
        response = JSON.parse(output.subarray(0, newline).toString('utf8'));
      } catch {
        fail('MCP modern discovery probe returned malformed JSON');
        return;
      }
      if (classifyModernDiscoveryResponse(DISCOVERY_REQUEST_ID, response) === 'legacy') {
        settle(() => resolve({ kind: 'legacy' }));
        return;
      }
      const discover = modernDiscoverResult(response);
      if (discover === undefined) {
        fail('MCP modern discovery probe returned an unsupported response');
        return;
      }
      settle(() => resolve({ kind: 'modern', discover }));
    });
    child.stdin.end(probeRequest());
  });
}
