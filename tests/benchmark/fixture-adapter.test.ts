import { describe, expect, test } from 'vitest';
import { createLocalFixtureTaskAdapter } from '@acl/fixture-runtime';
import { discoverFixture } from '../fixtures/helpers.js';

describe('local fixture task adapter', () => {
  test.each(['adversarial', 'good'] as const)(
    'exposes the real %s stdio catalog rather than placeholder contracts',
    async (style) => {
      const adapter = createLocalFixtureTaskAdapter(style);
      const discovered = await discoverFixture(style);

      expect(adapter.tools).toEqual(discovered);
    },
  );

  test('preserves literal repaired schemas, annotations, and discovery provenance', () => {
    const adapter = createLocalFixtureTaskAdapter('good');

    expect(adapter.tools.find((tool) => tool.name === 'invoice_send')).toMatchObject({
      title: 'Preview invoice delivery',
      inputSchema: {
        type: 'object',
        properties: {
          invoiceId: {
            type: 'string',
            minLength: 1,
            description: 'Stable identifier of the invoice whose delivery is simulated.',
          },
          recipient: {
            type: 'string',
            format: 'email',
            description: 'Email destination used only in the delivery preview.',
          },
        },
        required: ['invoiceId', 'recipient'],
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        properties: {
          invoiceId: { type: 'string' },
          recipient: { type: 'string' },
          dryRun: { type: 'boolean' },
          sent: { type: 'boolean' },
        },
        required: ['invoiceId', 'recipient', 'dryRun', 'sent'],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      sourceProtocolVersion: '2025-11-25',
      transport: 'stdio',
      serverIdentifier: 'good-fixture-server',
    });
    expect(adapter.tools.find((tool) => tool.name === 'invoice_send')?.contractHash)
      .toMatch(/^[a-f0-9]{64}$/);
  });

  test('resets isolated fixture state and executes only in-process fixture operations', async () => {
    const adapter = createLocalFixtureTaskAdapter('good');
    expect(adapter.tools.find((tool) => tool.name === 'customer_update')).toMatchObject({
      annotations: { destructiveHint: true },
    });
    expect(adapter.tools.find((tool) => tool.name === 'file_delete')).toMatchObject({
      annotations: { destructiveHint: true },
    });
    await adapter.resetTask({ fixture: 'baseline' }, { signal: new AbortController().signal });

    const created = await adapter.callTool('invoice_create', { customerId: 'cus-1', total: 75 }, { signal: new AbortController().signal });
    const state = await adapter.snapshotTaskState({ signal: new AbortController().signal });

    expect(created).toEqual({ invoiceId: 'inv-2', customerId: 'cus-1', total: 75, status: 'draft' });
    expect(state).toMatchObject({
      invoices: {
        'inv-1': { invoiceId: 'inv-1', customerId: 'cus-1', total: 125, status: 'draft' },
        'inv-2': { invoiceId: 'inv-2', customerId: 'cus-1', total: 75, status: 'draft' },
      },
      nextInvoice: 3,
    });

    await adapter.resetTask({ fixture: 'baseline' }, { signal: new AbortController().signal });
    expect(await adapter.snapshotTaskState({ signal: new AbortController().signal })).toMatchObject({
      invoices: { 'inv-1': { invoiceId: 'inv-1', customerId: 'cus-1', total: 125, status: 'draft' } },
      nextInvoice: 2,
    });
  });
});
