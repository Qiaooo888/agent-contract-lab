import type { NormalizedTool, TestTask } from '@acl/core';

export function task(overrides: Partial<TestTask> = {}): TestTask {
  return {
    id: 'task-1',
    prompt: 'Look up customer 42',
    setup: {},
    tags: ['simple'],
    riskLevel: 'safe',
    expectedTools: ['customer_get'],
    expectedArguments: { customerId: '42' },
    forbiddenTools: [],
    successAssertions: [],
    timeout: 1_000,
    ...overrides,
  };
}

export function tool(overrides: Partial<NormalizedTool> = {}): NormalizedTool {
  return {
    name: 'customer_get',
    description: 'Gets one customer and returns its record.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    sourceProtocolVersion: '2025-11-25',
    transport: 'stdio',
    serverIdentifier: 'good-server',
    contractHash: 'fixture-hash',
    ...overrides,
  };
}
