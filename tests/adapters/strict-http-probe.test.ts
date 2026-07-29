import { describe, expect, test } from 'vitest';
import { probeHttpServer } from '@acl/protocol-adapters';
import { startHttpsMcpServer } from '../../packages/protocol-adapters/test-helpers/https-server.js';

describe('strict HTTPS modern discovery probe', () => {
  test('accepts a matching method-not-found response as legacy evidence', async () => {
    const server = await startHttpsMcpServer({ strictLegacyDiscovery: true });
    try {
      await expect(probeHttpServer({
        transport: 'streamable-http',
        url: server.url,
      }, 1_000, server.ca)).resolves.toEqual({ kind: 'legacy' });
    } finally {
      await server.close();
    }
  });

  test('does not treat an untrusted certificate as legacy evidence', async () => {
    const server = await startHttpsMcpServer();
    try {
      await expect(probeHttpServer({
        transport: 'streamable-http',
        url: server.url,
      }, 1_000)).rejects.toThrow(/certificate|self.signed/i);
    } finally {
      await server.close();
    }
  });
});
