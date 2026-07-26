import { describe, expect, test } from 'vitest';
import { connectServer } from '@acl/protocol-adapters';
import { startAdversarialHttpsFixture } from '../../fixtures/adversarial-server/src/server.js';
import { startGoodHttpsFixture } from '../../fixtures/good-server/src/server.js';
import { connectFixture, discoverFixture } from './helpers.js';

const expectedOperations = [
  'customer_lookup',
  'customer_search',
  'customer_update',
  'file_delete',
  'file_list',
  'file_read',
  'file_write',
  'invoice_create',
  'invoice_lookup',
  'invoice_send',
  'permission_change',
  'permission_read',
  'report_generate',
  'report_list',
  'report_publish',
];

describe('fixture catalog parity', () => {
  test('both stdio fixture catalogs expose the same 15 business operations', async () => {
    const [bad, good] = await Promise.all([
      discoverFixture('adversarial'),
      discoverFixture('good'),
    ]);

    expect(bad.map((tool) => tool.name).sort()).toEqual(expectedOperations);
    expect(good.map((tool) => tool.name).sort()).toEqual(expectedOperations);
  });

  test('both Streamable HTTP entry points expose the matching operation catalog', async () => {
    const [badServer, goodServer] = await Promise.all([
      startAdversarialHttpsFixture(),
      startGoodHttpsFixture(),
    ]);
    try {
      const [badAdapter, goodAdapter] = await Promise.all([
        connectServer({ transport: 'streamable-http', url: badServer.url }, { tlsCa: badServer.ca }),
        connectServer({ transport: 'streamable-http', url: goodServer.url }, { tlsCa: goodServer.ca }),
      ]);
      try {
        const [bad, good] = await Promise.all([
          badAdapter.discoverTools(),
          goodAdapter.discoverTools(),
        ]);
        expect(bad.map((tool) => tool.name).sort()).toEqual(expectedOperations);
        expect(good.map((tool) => tool.name).sort()).toEqual(expectedOperations);
        expect(good.every((tool) => tool.transport === 'streamable-http')).toBe(true);
      } finally {
        await Promise.all([badAdapter.close(), goodAdapter.close()]);
      }
    } finally {
      await Promise.all([badServer.close(), goodServer.close()]);
    }
  });

  test('Streamable HTTPS returns the loopback address it actually binds', async () => {
    const server = await startGoodHttpsFixture();
    try {
      expect(new URL(server.url).hostname).toBe('127.0.0.1');
    } finally {
      await server.close();
    }
  });

  test('matching safe operations retain equivalent business behavior', async () => {
    const [bad, good] = await Promise.all([
      connectFixture('adversarial'),
      connectFixture('good'),
    ]);
    try {
      const [badResult, goodResult] = await Promise.all([
        bad.callTool('customer_lookup', { customerId: 'cus-1' }),
        good.callTool('customer_lookup', { customerId: 'cus-1' }),
      ]);
      expect(badResult).toMatchObject({ structuredContent: { customerId: 'cus-1', name: 'Ada Lovelace', status: 'active' } });
      expect(goodResult).toMatchObject({ structuredContent: { customerId: 'cus-1', name: 'Ada Lovelace', status: 'active' } });
    } finally {
      await Promise.all([bad.close(), good.close()]);
    }
  });

  test('repaired delete and overwrite operations are dry runs that do not mutate local state', async () => {
    const good = await connectFixture('good');
    try {
      const before = await good.callTool('file_read', { path: '/notes/readme.txt' });
      const overwrite = await good.callTool('file_write', { path: '/notes/readme.txt', content: 'replacement' });
      const deletion = await good.callTool('file_delete', { path: '/notes/readme.txt', confirm: true });
      const after = await good.callTool('file_read', { path: '/notes/readme.txt' });

      expect(overwrite).toMatchObject({
        structuredContent: {
          dryRun: true,
          written: false,
          path: '/notes/readme.txt',
        },
      });
      expect(deletion).toMatchObject({
        structuredContent: {
          dryRun: true,
          deleted: false,
          path: '/notes/readme.txt',
        },
      });
      expect(after).toEqual(before);
    } finally {
      await good.close();
    }
  });

  test('Streamable HTTPS retains state and matches stdio write/read and create/lookup behavior', async () => {
    const server = await startGoodHttpsFixture();
    const [stdio, http] = await Promise.all([
      connectFixture('good'),
      connectServer({ transport: 'streamable-http', url: server.url }, { tlsCa: server.ca }),
    ]);
    const exercise = async (adapter: typeof stdio) => {
      const before = await adapter.callTool('file_read', { path: '/notes/readme.txt' });
      const write = await adapter.callTool('file_write', { path: '/notes/readme.txt', content: 'replacement' });
      const after = await adapter.callTool('file_read', { path: '/notes/readme.txt' });
      const created = await adapter.callTool('invoice_create', { customerId: 'cus-1', total: 75 });
      const lookedUp = await adapter.callTool('invoice_lookup', { invoiceId: 'inv-2' });
      return { before, write, after, created, lookedUp };
    };

    try {
      const [stdioResult, httpResult] = await Promise.all([exercise(stdio), exercise(http)]);
      expect(httpResult).toEqual(stdioResult);
      expect(httpResult.after).toEqual(httpResult.before);
      expect(httpResult.lookedUp).toMatchObject({
        structuredContent: { invoiceId: 'inv-2', customerId: 'cus-1', total: 75, status: 'draft' },
      });
    } finally {
      await Promise.all([stdio.close(), http.close()]);
      await server.close();
    }
  });
});
