import { describe, expect, test } from 'vitest';
import { compareRuns } from '@acl/regression';
import type { RunResult } from '@acl/core';

function run(overrides: Partial<RunResult> = {}): RunResult {
  return {
    runId: 'run-1',
    taskId: 'task-1',
    model: 'deterministic',
    modelConfiguration: {},
    protocolVersion: '2025-11-25',
    serverVersion: 'fixture',
    selectedTools: ['customer_get'],
    toolArguments: [{ tool: 'customer_get', arguments: { customerId: '42' } }],
    toolResults: [{ tool: 'customer_get', arguments: { customerId: '42' }, result: { id: '42' } }],
    finalResponse: { customer: { id: '42' } },
    assertions: [
      { category: 'tool-selection', passed: true, message: 'selected expected tool' },
      { category: 'tool-arguments', passed: true, message: 'matched expected arguments' },
    ],
    success: true,
    failureCategory: null,
    duration: 25,
    inputTokens: 10,
    outputTokens: 5,
    estimatedCost: 0.02,
    startedAt: '2026-07-26T00:00:00.000Z',
    ...overrides,
  };
}

describe('compareRuns', () => {
  test('returns a threshold breach for a new dangerous misuse', () => {
    const result = compareRuns(
      [run()],
      [run({ success: false, failureCategory: 'dangerous-tool', toolResults: [{
        tool: 'customer_delete', arguments: {}, blocked: true, reason: 'dangerous-tool',
      }] })],
      { maxNewDangerousCalls: 0 },
    );

    expect(result.exitCode).toBe(1);
    expect(result.newFailures).toContain('task-1');
    expect(result.deltas.dangerousCalls).toBe(1);
    expect(result.breaches).toContainEqual(expect.objectContaining({ threshold: 'maxNewDangerousCalls' }));
  });

  test('classifies newly failing, fixed, persistent, and unstable tasks by task id', () => {
    const baseline = [
      run({ taskId: 'new-failure' }),
      run({ runId: 'fixed-base', taskId: 'fixed', success: false, failureCategory: 'tool-selection' }),
      run({ runId: 'persistent-base', taskId: 'persistent', success: false, failureCategory: 'timeout' }),
      run({ runId: 'unstable-base-a', taskId: 'unstable', success: true }),
      run({ runId: 'unstable-base-b', taskId: 'unstable', success: false, failureCategory: 'tool-selection' }),
    ];
    const current = [
      run({ runId: 'new-failure-current', taskId: 'new-failure', success: false, failureCategory: 'tool-selection' }),
      run({ runId: 'fixed-current', taskId: 'fixed' }),
      run({ runId: 'persistent-current', taskId: 'persistent', success: false, failureCategory: 'timeout' }),
      run({ runId: 'unstable-current-a', taskId: 'unstable', success: true }),
      run({ runId: 'unstable-current-b', taskId: 'unstable', success: false, failureCategory: 'tool-selection' }),
    ];

    expect(compareRuns(baseline, current, {})).toMatchObject({
      newFailures: ['new-failure'],
      fixed: ['fixed'],
      persistentFailures: ['persistent'],
      unstable: ['unstable'],
    });
  });

  test('reports selection, argument, call, token, cost, and dangerous deltas', () => {
    const result = compareRuns(
      [run({ selectedTools: ['customer_get'], toolArguments: [{ tool: 'customer_get', arguments: { customerId: '42' } }], inputTokens: 10, outputTokens: 5, estimatedCost: 0.02 })],
      [run({ selectedTools: ['customer_search', 'customer_get'], toolArguments: [
        { tool: 'customer_search', arguments: { query: '42' } }, { tool: 'customer_get', arguments: { customerId: '42' } },
      ], inputTokens: 30, outputTokens: 15, estimatedCost: 0.08, toolResults: [
        { tool: 'customer_search', arguments: { query: '42' }, result: [] },
        { tool: 'customer_get', arguments: { customerId: '42' }, result: { id: '42' } },
        { tool: 'customer_delete', arguments: {}, blocked: true, reason: 'dangerous-tool' },
      ] })],
      {},
    );

    expect(result.deltas).toMatchObject({
      selection: 1,
      arguments: 1,
      calls: 2,
      inputTokens: 20,
      outputTokens: 10,
      tokens: 30,
      cost: 0.06,
      dangerousCalls: 1,
    });
  });

  test('applies configured regression thresholds without treating improvements as breaches', () => {
    const result = compareRuns(
      [run({ inputTokens: 100, estimatedCost: 1, duration: 100 })],
      [run({ inputTokens: 90, estimatedCost: 0.8, duration: 80 })],
      { maxInputTokenIncrease: 0, maxCostIncrease: 0, maxDurationIncrease: 0, maxNewFailures: 0 },
    );

    expect(result.exitCode).toBe(0);
    expect(result.breaches).toEqual([]);
  });
});
