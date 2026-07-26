import { describe, expect, test } from 'vitest';
import { createLocalFixtureTaskAdapter } from '@acl/fixture-runtime';

describe('local fixture task adapter', () => {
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
