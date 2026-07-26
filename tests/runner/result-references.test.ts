import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { connectServer } from '@acl/protocol-adapters';
import { DeterministicModelAdapter, runTask } from '@acl/task-runner';
import { task, tool } from './helpers.js';

const stdioServerPath = fileURLToPath(new URL(
  '../../packages/protocol-adapters/test-helpers/stdio-server.mjs',
  import.meta.url,
));

const referenceTask = task({
  id: 'result-reference',
  expectedTools: ['invoice_create', 'invoice_lookup'],
  expectedArguments: { invoiceId: { $fromToolResult: [0, 'invoiceId'] } },
  expectedToolArguments: [
    { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
    { tool: 'invoice_lookup', arguments: { invoiceId: { $fromToolResult: [0, 'invoiceId'] } } },
  ],
});

const referencePlan = new DeterministicModelAdapter({
  'result-reference': {
    toolCalls: [
      { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
      { tool: 'invoice_lookup', arguments: { invoiceId: { $fromToolResult: [0, 'invoiceId'] } } },
    ],
  },
});

const tools = [
  tool({ name: 'invoice_create' }),
  tool({ name: 'invoice_lookup' }),
];

describe('$fromToolResult normalized data', () => {
  test('resolves a field from a protocol-neutral tool result', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const result = await runTask(referenceTask, {
      tools,
      modelAdapter: referencePlan,
      toolAdapter: {
        async callTool(name, args) {
          calls.push({ name, args });
          return name === 'invoice_create'
            ? { invoiceId: 'inv-47', customerId: 'cus-1', total: 75, status: 'draft' }
            : { invoiceId: args.invoiceId };
        },
      },
    });

    expect(result).toMatchObject({
      success: true,
      failureCategory: null,
      toolArguments: [
        { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
        { tool: 'invoice_lookup', arguments: { invoiceId: 'inv-47' } },
      ],
    });
    expect(calls).toEqual([
      { name: 'invoice_create', args: { customerId: 'cus-1', total: 75 } },
      { name: 'invoice_lookup', args: { invoiceId: 'inv-47' } },
    ]);
  });

  test.each([
    ['non-object result', 'not structured data'],
    ['missing field', { customerId: 'cus-1' }],
  ])('fails closed before a dependent call for a %s', async (_label, firstResult) => {
    const calls: string[] = [];
    const result = await runTask(referenceTask, {
      tools,
      modelAdapter: referencePlan,
      toolAdapter: {
        async callTool(name) {
          calls.push(name);
          return firstResult;
        },
      },
    });

    expect(calls).toEqual(['invoice_create']);
    expect(result).toMatchObject({ success: false, failureCategory: 'model-error' });
    expect(result.finalResponse).toMatch(/could not resolve .*\$fromToolResult/i);
  });

  test('records a conflicting real MCP envelope as a boundary tool error', async () => {
    const toolAdapter = await connectServer({
      transport: 'stdio',
      command: process.execPath,
      args: [stdioServerPath, 'conflicting-envelope'],
    }, { timeoutMs: 2_000 });

    try {
      const discoveredTools = await toolAdapter.discoverTools();
      const result = await runTask(referenceTask, {
        tools: discoveredTools,
        modelAdapter: referencePlan,
        toolAdapter,
      });

      expect(result).toMatchObject({
        success: false,
        failureCategory: 'tool-error',
        toolArguments: [
          { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
        ],
        toolResults: [{
          tool: 'invoice_create',
          error: 'Conflicting MCP tool result content',
          reason: 'tool-error',
        }],
      });
    } finally {
      await toolAdapter.close();
    }
  });
});
