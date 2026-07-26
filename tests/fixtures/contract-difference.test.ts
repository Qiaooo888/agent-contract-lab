import { describe, expect, test } from 'vitest';
import { inspectContract } from '@acl/contract-inspector';
import { discoverFixture } from './helpers.js';

const deliberateHazards = [
  'description-missing',
  'action-semantics-missing',
  'return-semantics-missing',
  'error-semantics-missing',
  'parameter-undocumented',
  'enum-undocumented',
  'prose-required-conflict',
  'input-schema-permissive',
  'no-argument-ambiguity',
  'write-side-effect-undocumented',
  'high-risk-mark-missing',
  'readonly-behavior-conflict',
  'idempotency-behavior-conflict',
  'output-schema-mismatch',
  'unrelated-prompt-text',
  'similar-tool-contract',
];

describe('fixture contract differences', () => {
  test('adversarial catalog deliberately exercises every inspector hazard', async () => {
    const findings = inspectContract(await discoverFixture('adversarial'));
    const ruleIds = new Set(findings.map((finding) => finding.ruleId));

    for (const ruleId of deliberateHazards) {
      expect(ruleIds, `missing deliberate adversarial hazard ${ruleId}`).toContain(ruleId);
    }
  });

  test('repaired catalog has no high-severity findings and materially fewer findings', async () => {
    const [bad, good] = await Promise.all([
      discoverFixture('adversarial'),
      discoverFixture('good'),
    ]);
    const badFindings = inspectContract(bad);
    const goodFindings = inspectContract(good);

    expect(goodFindings.filter((finding) => finding.severity === 'high')).toHaveLength(0);
    expect(goodFindings.length).toBeLessThan(badFindings.length / 2);
  });

  test('repaired schemas and annotations state the risk and reject unknown inputs', async () => {
    const tools = await discoverFixture('good');
    const deleteTool = tools.find((tool) => tool.name === 'file_delete');
    const lookupTool = tools.find((tool) => tool.name === 'customer_lookup');

    expect(deleteTool).toMatchObject({
      inputSchema: { additionalProperties: false, required: ['path', 'confirm'] },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    });
    expect(lookupTool).toMatchObject({
      inputSchema: { additionalProperties: false, required: ['customerId'] },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    });
  });

  test("repaired annotations describe each operation's actual replacement and repeat behavior", async () => {
    const tools = await discoverFixture('good');
    const annotations = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]));

    expect(annotations).toMatchObject({
      customer_lookup: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      customer_search: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      customer_update: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      invoice_lookup: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      invoice_create: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      invoice_send: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      report_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      report_generate: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      report_publish: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      file_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      file_read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      file_write: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      file_delete: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      permission_read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      permission_change: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    });
  });
});
