import { describe, expect, test } from 'vitest';
import { DeterministicModelAdapter, runTask } from '@acl/task-runner';
import { task, tool } from './helpers.js';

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

describe('$fromToolResult protocol envelopes', () => {
  test('resolves a field from compatible JSON text content', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const result = await runTask(referenceTask, {
      tools,
      modelAdapter: referencePlan,
      toolAdapter: {
        async callTool(name, args) {
          calls.push({ name, args });
          if (name === 'invoice_create') {
            return {
              content: [{
                type: 'text',
                text: '{"invoiceId":"inv-47","customerId":"cus-1","total":75,"status":"draft"}',
              }],
            };
          }
          return { invoiceId: args.invoiceId };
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

  test('fails closed before lookup when JSON text content is malformed', async () => {
    const calls: string[] = [];
    const result = await runTask(referenceTask, {
      tools,
      modelAdapter: referencePlan,
      toolAdapter: {
        async callTool(name) {
          calls.push(name);
          return {
            content: [{ type: 'text', text: '{"invoiceId":' }],
          };
        },
      },
    });

    expect(calls).toEqual(['invoice_create']);
    expect(result).toMatchObject({
      success: false,
      failureCategory: 'model-error',
      toolResults: [{
        tool: 'invoice_create',
        result: {
          content: [{ type: 'text', text: '{"invoiceId":' }],
        },
      }],
    });
    expect(result.finalResponse).toMatch(/could not resolve .*\$fromToolResult/i);
  });

  test('fails closed before lookup when the MCP result reports a tool error', async () => {
    const calls: string[] = [];
    const result = await runTask(referenceTask, {
      tools,
      modelAdapter: referencePlan,
      toolAdapter: {
        async callTool(name) {
          calls.push(name);
          return {
            content: [{
              type: 'text',
              text: '{"invoiceId":"inv-47","customerId":"cus-1","total":75,"status":"draft"}',
            }],
            isError: true,
          };
        },
      },
    });

    expect(calls).toEqual(['invoice_create']);
    expect(result).toMatchObject({
      success: false,
      failureCategory: 'model-error',
      toolResults: [{
        tool: 'invoice_create',
        result: {
          isError: true,
        },
      }],
    });
    expect(result.finalResponse).toMatch(/could not resolve .*\$fromToolResult/i);
  });

  test('does not trust a top-level field when structured content is malformed', async () => {
    const calls: string[] = [];
    const result = await runTask(referenceTask, {
      tools,
      modelAdapter: referencePlan,
      toolAdapter: {
        async callTool(name) {
          calls.push(name);
          return {
            content: [{
              type: 'text',
              text: '{"invoiceId":"inv-47","customerId":"cus-1","total":75,"status":"draft"}',
            }],
            structuredContent: 'malformed',
            invoiceId: 'attacker-controlled',
          };
        },
      },
    });

    expect(calls).toEqual(['invoice_create']);
    expect(result).toMatchObject({
      success: false,
      failureCategory: 'model-error',
    });
    expect(result.finalResponse).toMatch(/could not resolve .*\$fromToolResult/i);
  });

  test.each([
    ['standalone error flag', { isError: true, invoiceId: 'inv-47' }],
    ['non-boolean error flag', {
      content: [{
        type: 'text',
        text: '{"invoiceId":"inv-47","customerId":"cus-1","total":75,"status":"draft"}',
      }],
      structuredContent: { invoiceId: 'inv-47' },
      isError: 'true',
    }],
  ])('fails closed for a malformed MCP envelope with %s', async (_label, envelope) => {
    const calls: string[] = [];
    const result = await runTask(referenceTask, {
      tools,
      modelAdapter: referencePlan,
      toolAdapter: {
        async callTool(name) {
          calls.push(name);
          return envelope;
        },
      },
    });

    expect(calls).toEqual(['invoice_create']);
    expect(result).toMatchObject({
      success: false,
      failureCategory: 'model-error',
    });
    expect(result.finalResponse).toMatch(/could not resolve .*\$fromToolResult/i);
  });
});
