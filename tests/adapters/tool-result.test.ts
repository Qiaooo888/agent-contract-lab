import { describe, expect, test } from 'vitest';
import { normalizeCallToolResult } from '@acl/protocol-adapters';

describe('MCP CallToolResult normalization', () => {
  test('treats structuredContent as authoritative with empty, explanatory, or multimodal content', () => {
    const structuredContent = { invoiceId: 'inv-structured' };

    expect(normalizeCallToolResult({
      content: [],
      structuredContent,
    })).toEqual(structuredContent);
    expect(normalizeCallToolResult({
      content: [{ type: 'text', text: 'Invoice created.' }],
      structuredContent,
    })).toEqual(structuredContent);
    expect(normalizeCallToolResult({
      content: [
        { type: 'text', text: 'Invoice created.' },
        { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
        {
          type: 'resource',
          resource: { uri: 'file:///invoice.txt', text: 'invoice attachment' },
        },
      ],
      structuredContent,
    })).toEqual(structuredContent);
    expect(normalizeCallToolResult({
      content: [
        { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
        { type: 'text', text: JSON.stringify(structuredContent) },
      ],
      structuredContent,
    })).toEqual(structuredContent);
    expect(normalizeCallToolResult({
      content: [
        { type: 'text', text: '{"invoiceId":"first-alternate"}' },
        { type: 'text', text: '{"invoiceId":"second-alternate"}' },
      ],
      structuredContent,
    })).toEqual(structuredContent);
  });

  test('preserves empty, multiple, image, and resource content when structuredContent is absent', () => {
    const image = { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' };
    const resource = {
      type: 'resource',
      resource: { uri: 'file:///invoice.txt', text: 'invoice attachment' },
    };

    expect(normalizeCallToolResult({ content: [] })).toEqual([]);
    expect(normalizeCallToolResult({ content: [image] })).toEqual([image]);
    expect(normalizeCallToolResult({ content: [resource] })).toEqual([resource]);
    expect(normalizeCallToolResult({
      content: [{ type: 'text', text: 'Invoice created.' }, image, resource],
    })).toEqual([{ type: 'text', text: 'Invoice created.' }, image, resource]);
  });

  test('normalizes a single text result while accepting malformed JSON text beside structuredContent', () => {
    const structuredContent = { invoiceId: 'inv-structured' };

    expect(normalizeCallToolResult({
      content: [{ type: 'text', text: 'Invoice created.' }],
    })).toBe('Invoice created.');
    expect(normalizeCallToolResult({
      content: [{ type: 'text', text: '{"invoiceId":"inv-text"}' }],
    })).toEqual({ invoiceId: 'inv-text' });
    expect(normalizeCallToolResult({
      content: [{ type: 'text', text: '{"invoiceId":' }],
      structuredContent,
    })).toEqual(structuredContent);
  });

  test('fails closed for exactly one conflicting JSON text representation', () => {
    const structuredContent = { invoiceId: 'inv-structured' };

    expect(() => normalizeCallToolResult({
      content: [{ type: 'text', text: '{"invoiceId":"inv-text"}' }],
      structuredContent,
    })).toThrow(/conflicting MCP tool result content/i);
    expect(() => normalizeCallToolResult({
      content: [
        { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
        { type: 'text', text: '{"invoiceId":"inv-text"}' },
      ],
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
    expect(() => normalizeCallToolResult({ content: {} }))
      .toThrow(/content must be an array/i);
    expect(() => normalizeCallToolResult({ content: [], structuredContent: [] }))
      .toThrow(/structured tool result must be a JSON object/i);
    expect(() => normalizeCallToolResult({
      content: [{ type: 'text' }],
      structuredContent: {},
    })).toThrow(/content block/i);
    expect(() => normalizeCallToolResult({
      _meta: 42,
      content: [],
      structuredContent: {},
    })).toThrow(/envelope was malformed/i);
  });
});
