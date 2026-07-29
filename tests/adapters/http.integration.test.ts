import { describe, expect, test } from 'vitest';
import { connectServer } from '@acl/protocol-adapters';
import { startHttpsMcpServer } from '../../packages/protocol-adapters/test-helpers/https-server.js';

describe('Streamable HTTP protocol adapter', () => {
  test('uses strict modern discovery before connecting to a modern HTTPS server', async () => {
    const server = await startHttpsMcpServer({ modernDiscovery: true });
    try {
      const adapter = await connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      try {
        await expect(adapter.discoverTools()).resolves.toEqual([]);
        expect(adapter.negotiation).toEqual({
          protocolVersion: '2026-07-28',
          connectionMode: 'modern-discovery',
        });
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });

  test('discovers normalized tools over HTTPS with an explicitly trusted test CA', async () => {
    const server = await startHttpsMcpServer({ strictLegacyDiscovery: true });
    try {
      const adapter = await connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      });
      try {
        const tools = await adapter.discoverTools();
        expect(tools).toHaveLength(1);
        expect(tools[0]).toMatchObject({
          name: 'customer_get',
          transport: 'streamable-http',
          serverIdentifier: 'good-https-server',
          sourceProtocolVersion: '2025-11-25',
          annotations: { readOnlyHint: true },
        });
        expect(adapter.negotiation).toEqual({
          protocolVersion: '2025-11-25',
          connectionMode: 'legacy-fallback',
        });
        await expect(adapter.callTool('customer_get', { id: 'cus-9' })).resolves.toEqual({
          id: 'cus-9',
          name: 'Grace',
        });
      } finally {
        await adapter.close();
      }
    } finally {
      await server.close();
    }
  });

  test('does not silently disable TLS certificate verification', async () => {
    const server = await startHttpsMcpServer({ strictLegacyDiscovery: false });
    try {
      await expect(connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
      })).rejects.toThrow(/certificate|self.signed/i);
    } finally {
      await server.close();
    }
  });

  test('fails closed when a legacy HTTP endpoint does not explicitly reject modern discovery', async () => {
    const server = await startHttpsMcpServer({ strictLegacyDiscovery: false });
    try {
      await expect(connectServer({
        transport: 'streamable-http',
        url: server.url,
      }, {
        timeoutMs: 2_000,
        tlsCa: server.ca,
      })).rejects.toThrow(/modern discovery probe.*HTTP 400/i);
    } finally {
      await server.close();
    }
  });
});
