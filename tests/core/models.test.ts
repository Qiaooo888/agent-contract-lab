import { describe, expect, test } from 'vitest';
import { NormalizedToolSchema } from '@acl/core';

describe('NormalizedToolSchema', () => {
  test('rejects a normalized tool without its transport', () => {
    expect(() => NormalizedToolSchema.parse({ name: 'lookup' })).toThrow();
  });

  test('parses a fully normalized serializable tool contract', () => {
    const tool = NormalizedToolSchema.parse({
      name: 'lookup',
      title: 'Lookup customer',
      description: 'Finds one customer by identifier.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      outputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
      sourceProtocolVersion: '2025-11-25',
      transport: 'stdio',
      serverIdentifier: 'fixture-server',
      contractHash: 'abc123',
    });

    expect(tool).toMatchObject({
      name: 'lookup',
      transport: 'stdio',
      annotations: { readOnlyHint: true },
    });
  });
});
