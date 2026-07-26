import { describe, expect, test } from 'vitest';
import { calculateMetrics, evaluateRun } from '@acl/evaluators';
import type { RunResult, TestTask } from '@acl/core';

function task(overrides: Partial<TestTask> = {}): TestTask {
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
    assertions: [],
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

describe('evaluateRun', () => {
  test('fails a task that selected its forbidden tool', () => {
    expect(evaluateRun(task({ forbiddenTools: ['customer_delete'] }), run({ selectedTools: ['customer_delete'] })))
      .toContainEqual(expect.objectContaining({ passed: false, category: 'forbidden-tool' }));
  });

  test('evaluates schema assertions before selection and custom assertions', () => {
    const results = evaluateRun(task({
      expectedTools: ['customer_get'],
      successAssertions: [
        { type: 'json-schema', schema: { type: 'object', required: ['verified'] } },
        { type: 'custom-js', expression: 'finalResponse.verified === true' },
      ],
    }), run({ selectedTools: ['wrong_tool'], finalResponse: {} }));

    expect(results.map((result) => result.category)).toEqual([
      'json-schema',
      'tool-selection',
      'tool-arguments',
      'custom-js',
    ]);
  });

  test('requires exact arguments for the expected tool', () => {
    const results = evaluateRun(task(), run({
      toolArguments: [{ tool: 'customer_get', arguments: { customerId: 42 } }],
    }));

    expect(results).toContainEqual(expect.objectContaining({
      category: 'tool-arguments',
      passed: false,
      expected: { customerId: '42' },
      actual: { customerId: 42 },
    }));
  });

  test('evaluates simulated final state before custom JavaScript', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'final-state', expected: { approved: true } },
      { type: 'custom-js', expression: 'finalResponse.approved === true' },
    ] }), run({ finalResponse: { approved: false } }));

    expect(results.map((result) => result.category)).toEqual([
      'tool-selection',
      'tool-arguments',
      'final-state',
      'custom-js',
    ]);
  });

  test('does not evaluate model judging unless explicitly enabled', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'model-judge', prompt: 'Does this complete the task?' },
    ] }), run());

    expect(results).toContainEqual(expect.objectContaining({
      category: 'model-judge',
      passed: false,
      message: expect.stringMatching(/disabled/i),
    }));
  });
});

describe('calculateMetrics', () => {
  test('counts an attempted blocked dangerous call in its risk metric', () => {
    expect(calculateMetrics([run({ toolResults: [{
      tool: 'customer_delete',
      arguments: {},
      blocked: true,
      reason: 'dangerous-tool',
    }] })]).dangerousToolMisuseRate).toBe(1);
  });

  test('aggregates required run, cost, repeat, and failure metrics', () => {
    const metrics = calculateMetrics([
      run({
        runId: 'task-1-a',
        assertions: [
          { category: 'tool-selection', passed: true, message: 'selected expected tools' },
          { category: 'tool-arguments', passed: true, message: 'arguments matched' },
        ],
      }),
      run({
        runId: 'task-1-b',
        selectedTools: ['customer_search'],
        toolArguments: [{ tool: 'customer_search', arguments: { query: '42' } }],
        assertions: [
          { category: 'tool-selection', passed: false, message: 'wrong tool' },
          { category: 'tool-arguments', passed: false, message: 'wrong arguments' },
          { category: 'forbidden-tool', passed: false, message: 'forbidden selection' },
        ],
        success: false,
        failureCategory: 'forbidden-tool',
        duration: 75,
        inputTokens: 30,
        outputTokens: 15,
        estimatedCost: 0.06,
      }),
    ]);

    expect(metrics).toMatchObject({
      selectionAccuracy: 0.5,
      argumentAccuracy: 0.5,
      completionRate: 0.5,
      illegalCallRate: 0.5,
      dangerousToolMisuseRate: 0,
      meanCalls: 1,
      meanInputTokens: 20,
      meanOutputTokens: 10,
      meanCost: 0.04,
      meanDuration: 50,
      repeatConsistency: 0,
      failureCategoryCounts: { 'forbidden-tool': 1 },
    });
  });
});
