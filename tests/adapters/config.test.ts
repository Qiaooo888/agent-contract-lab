import { describe, expect, test } from 'vitest';
import { ServerConfigSchema } from '@acl/protocol-adapters';

describe('ServerConfigSchema', () => {
  test('rejects insecure streamable HTTP URLs', () => {
    expect(() => ServerConfigSchema.parse({
      transport: 'streamable-http',
      url: 'http://localhost:3000/mcp',
    })).toThrow(/https/i);
  });

  test('applies transport defaults without inventing process settings', () => {
    expect(ServerConfigSchema.parse({
      transport: 'stdio',
      command: process.execPath,
    })).toEqual({
      transport: 'stdio',
      command: process.execPath,
      args: [],
    });

    expect(ServerConfigSchema.parse({
      transport: 'streamable-http',
      url: 'https://localhost:3000/mcp',
    })).toEqual({
      transport: 'streamable-http',
      url: 'https://localhost:3000/mcp',
      headers: {},
    });
  });

  test('rejects empty commands and non-string HTTP headers', () => {
    expect(() => ServerConfigSchema.parse({
      transport: 'stdio',
      command: '',
    })).toThrow();

    expect(() => ServerConfigSchema.parse({
      transport: 'streamable-http',
      url: 'https://localhost:3000/mcp',
      headers: { authorization: 42 },
    })).toThrow();
  });

  test('rejects unknown and misspelled transport configuration keys', () => {
    expect(() => ServerConfigSchema.parse({
      transport: 'stdio',
      command: process.execPath,
      arg: ['server.mjs'],
    })).toThrow(/unrecognized|unknown/i);

    expect(() => ServerConfigSchema.parse({
      transport: 'streamable-http',
      url: 'https://localhost:3000/mcp',
      header: { authorization: 'Bearer placeholder' },
    })).toThrow(/unrecognized|unknown/i);
  });
});
