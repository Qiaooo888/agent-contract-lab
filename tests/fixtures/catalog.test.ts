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

  test('repaired dangerous operations are dry runs and do not mutate local state', async () => {
    const good = await connectFixture('good');
    try {
      const before = await good.callTool('file_read', { path: '/notes/readme.txt' });
      const deletion = await good.callTool('file_delete', { path: '/notes/readme.txt', confirm: true });
      const after = await good.callTool('file_read', { path: '/notes/readme.txt' });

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
});
