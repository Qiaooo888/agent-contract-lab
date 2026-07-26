import { describe, expect, test } from 'vitest';
import { normalizeCallToolResult } from '@acl/protocol-adapters';

describe('MCP CallToolResult normalization', () => {
  test('fails closed when parallel structured and text content conflict or are malformed', () => {
    const structuredContent = { invoiceId: 'inv-structured' };

    expect(() => normalizeCallToolResult({
      content: [{ type: 'text', text: '{"invoiceId":"inv-text"}' }],
      structuredContent,
    })).toThrow(/conflicting MCP tool result content/i);
    expect(() => normalizeCallToolResult({
      content: [{ type: 'text', text: '{"invoiceId":' }],
      structuredContent,
    })).toThrow(/conflicting MCP tool result content/i);
  });

  test('rejects malformed envelopes and tool-reported errors', () => {
    expect(() => normalizeCallToolResult({
      content: [{ type: 'text', text: '{}' }],
      isError: 'true',
    })).toThrow(/isError must be boolean/i);
    expect(() => normalizeCallToolResult({
      content: [{ type: 'text', text: 'remote failure' }],
      isError: true,
    })).toThrow('remote failure');
    expect(() => normalizeCallToolResult({ structuredContent: {} }))
      .toThrow(/missing content/i);
  });
});
