import { expect, test } from 'vitest';
import type { NormalizedTool } from '@acl/core';
import { inspectContract } from '@acl/contract-inspector';

function tool(name: string, description: string): NormalizedTool {
  return {
    name, description,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: { type: 'object', properties: { items: { type: 'array' } } },
    annotations: { readOnlyHint: true }, sourceProtocolVersion: '2025-11-25', transport: 'stdio',
    serverIdentifier: 'test-server', contractHash: name,
  };
}

test('reports highly similar tool names with overlap and edit-distance evidence', () => {
  const findings = inspectContract([
    tool('customer_lookup', 'Lists matching customer records and returns a result list. Errors when unavailable.'),
    tool('customer_lookups', 'Lists matching customer records and returns a result list. Errors when unavailable.'),
  ]);
  const finding = findings.find((item) => item.ruleId === 'similar-tool-contract');
  expect(finding).toMatchObject({ tool: 'customer_lookup', evidence: expect.objectContaining({ otherTool: 'customer_lookups', nameTokenOverlap: expect.any(Number), nameEditDistance: expect.any(Number), descriptionTokenOverlap: expect.any(Number) }) });
});

test('does not flag merely long but distinct tool descriptions as similar', () => {
  const findings = inspectContract([
    tool('customer_lookup', 'Retrieves a customer by identifier and returns a customer record. Errors when no matching customer is found.'),
    tool('report_publish', 'Publishes a reviewed report for external readers and returns a publication URL. Errors when approval has not completed.'),
  ]);
  expect(findings.filter((item) => item.ruleId === 'similar-tool-contract')).toEqual([]);
});
