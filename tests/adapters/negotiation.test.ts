import { describe, expect, test } from 'vitest';
import {
  classifyModernDiscoveryResponse,
  createProtocolNegotiationEvidence,
} from '@acl/protocol-adapters';

describe('MCP modern discovery classification', () => {
  test('accepts only a matching JSON-RPC method-not-found response as legacy evidence', () => {
    expect(classifyModernDiscoveryResponse(41, {
      jsonrpc: '2.0',
      id: 41,
      error: { code: -32601, message: 'Method not found' },
    })).toBe('legacy');
  });

  test.each([
    ['a mismatched response id', {
      jsonrpc: '2.0',
      id: 42,
      error: { code: -32601, message: 'Method not found' },
    }],
    ['a generic server error', {
      jsonrpc: '2.0',
      id: 41,
      error: { code: -32603, message: 'Internal error' },
    }],
    ['a malformed response', { jsonrpc: '2.0', id: 41 }],
    ['an absent response', undefined],
  ])('does not infer legacy from %s', (_label, response) => {
    expect(classifyModernDiscoveryResponse(41, response)).toBe('invalid');
  });

  test('returns immutable negotiation evidence with the actual connection mode', () => {
    const evidence = createProtocolNegotiationEvidence('2026-07-28', 'modern-discovery');

    expect(evidence).toEqual({
      protocolVersion: '2026-07-28',
      connectionMode: 'modern-discovery',
    });
    expect(Object.isFrozen(evidence)).toBe(true);
  });
});
