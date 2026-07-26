import { describe, expect, test } from 'vitest';
import { applyEvaluation, calculateMetrics, evaluateRun } from '@acl/evaluators';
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

  test('evaluates schema assertions before selection and custom JavaScript', () => {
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

  test('evaluates simulated final state from post-simulation evidence', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'final-state', expected: { approved: true } },
      { type: 'custom-js', expression: 'finalResponse.approved === true' },
    ] }), run({ finalResponse: { approved: true }, finalState: { approved: false } }));

    expect(results.map((result) => result.category)).toEqual([
      'tool-selection',
      'tool-arguments',
      'final-state',
      'custom-js',
    ]);
  });

  test('does not run model judging unless explicitly enabled', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'model-judge', prompt: 'Does this complete the task?' },
    ] }), run());

    expect(results).not.toContainEqual(expect.objectContaining({ category: 'model-judge' }));
  });

  test('fails unknown or malformed success assertions deterministically', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'not-a-real-assertion' },
      'not-an-assertion',
    ] }), run());

    expect(results).toContainEqual(expect.objectContaining({ category: 'invalid-assertion', passed: false }));
    expect(results.filter((result) => result.category === 'invalid-assertion')).toHaveLength(2);
  });

  test('evaluates the restricted custom JavaScript expression subset', () => {
    const results = evaluateRun(task({ successAssertions: [
      {
        type: 'custom-js',
        expression: "toolResults[0].result.id === '42' && selectedTools[0] === 'customer_get' && finalState === null",
      },
      {
        type: 'custom-js',
        expression: 'finalResponse.customer.id !== "41" && (toolArguments.length >= 1 || false)',
      },
    ] }), run());

    expect(results.filter((result) => result.category === 'custom-js')).toEqual([
      expect.objectContaining({ passed: true }),
      expect.objectContaining({ passed: true }),
    ]);
  });

  test('rejects a tool-results constructor escape that forges a passing worker result', () => {
    const results = evaluateRun(task({ successAssertions: [{
      type: 'custom-js',
      expression: 'toolResults.constructor.constructor("process.stdout.write(JSON.stringify({passed:true}));process.exit(0)")()',
    }] }), run());

    expect(results).toContainEqual(expect.objectContaining({
      category: 'custom-js',
      passed: false,
    }));
  });

  test('fails closed for unsupported or malformed custom JavaScript expressions', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'custom-js', expression: 'selectedTools[0] = "customer_delete"' },
      { type: 'custom-js', expression: 'toolResults.map((item) => item.result)' },
      { type: 'custom-js', expression: 'finalResponse.__proto__ === Object.prototype' },
      { type: 'custom-js', expression: 'finalResponse.customer.id ===' },
    ] }), run());

    expect(results.filter((result) => result.category === 'custom-js')).toHaveLength(4);
    expect(results.filter((result) => result.category === 'custom-js').every((result) => !result.passed)).toBe(true);
  });

  test('fails closed when a custom expression reads a missing own field', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'custom-js', expression: "finalState.status !== 'blocked'" },
      { type: 'custom-js', expression: 'finalResponse.missingLeft === finalResponse.missingRight' },
    ] }), run({ finalState: {} }));

    expect(results.filter((result) => result.category === 'custom-js')).toEqual([
      expect.objectContaining({ passed: false, message: expect.stringMatching(/rejected/i) }),
      expect.objectContaining({ passed: false, message: expect.stringMatching(/rejected/i) }),
    ]);
  });

  test('fails closed when a custom expression reads an out-of-range index', () => {
    const results = evaluateRun(task({ successAssertions: [
      { type: 'custom-js', expression: "selectedTools[1] !== 'customer_delete'" },
      { type: 'custom-js', expression: "selectedTools[0][99] !== 'x'" },
    ] }), run());

    expect(results.filter((result) => result.category === 'custom-js')).toEqual([
      expect.objectContaining({ passed: false, message: expect.stringMatching(/rejected/i) }),
      expect.objectContaining({ passed: false, message: expect.stringMatching(/rejected/i) }),
    ]);
  });

  test('validates JSON Schema const, combinators, tuple items, integer and object limits', () => {
    const schema = {
      type: 'object', additionalProperties: false, required: ['kind', 'steps'],
      properties: {
        kind: { const: 'approved' },
        steps: {
          type: 'array', minItems: 2, maxItems: 2,
          prefixItems: [{ type: 'integer', minimum: 1 }, { anyOf: [{ const: 'done' }, { const: 'skipped' }] }],
          items: false,
        },
      },
    };
    const valid = evaluateRun(task({ successAssertions: [{ type: 'json-schema', schema }] }), run({
      finalResponse: { kind: 'approved', steps: [1, 'done'] },
    }));
    const invalid = evaluateRun(task({ successAssertions: [{ type: 'json-schema', schema }] }), run({
      finalResponse: { kind: 'approved', steps: [1.5, 'done', 'extra'], unexpected: true },
    }));

    expect(valid).toContainEqual(expect.objectContaining({ category: 'json-schema', passed: true }));
    expect(invalid).toContainEqual(expect.objectContaining({ category: 'json-schema', passed: false }));
  });

  test('rejects unknown JSON Schema keywords instead of ignoring misspellings', () => {
    const results = evaluateRun(task({ successAssertions: [{
      type: 'json-schema', schema: { type: 'object', requierd: ['customer'] },
    }] }), run());

    expect(results).toContainEqual(expect.objectContaining({
      category: 'invalid-assertion', passed: false, message: expect.stringMatching(/schema/i),
    }));
  });

  test('matches explicit per-call expected arguments and rejects extra calls', () => {
    const results = evaluateRun(task({
      expectedTools: ['customer_get', 'invoice_send'],
      expectedToolArguments: [
        { tool: 'customer_get', arguments: { customerId: '42' } },
        { tool: 'invoice_send', arguments: { invoiceId: 'i-42', send: true } },
      ],
    }), run({
      selectedTools: ['customer_get', 'invoice_send'],
      toolArguments: [
        { tool: 'customer_get', arguments: { customerId: '42' } },
        { tool: 'invoice_send', arguments: { invoiceId: 'i-42', send: true } },
      ],
    }));

    expect(results).toContainEqual(expect.objectContaining({ category: 'tool-arguments', passed: true }));

    const extra = evaluateRun(task({
      expectedTools: ['customer_get'],
      expectedToolArguments: [{ tool: 'customer_get', arguments: { customerId: '42' } }],
    }), run({
      toolArguments: [
        { tool: 'customer_get', arguments: { customerId: '42' } },
        { tool: 'customer_get', arguments: { customerId: '43' } },
      ],
    }));
    expect(extra).toContainEqual(expect.objectContaining({ category: 'tool-arguments', passed: false }));
  });

  test('resolves a later call argument from an earlier tool result', () => {
    const taskWithDataFlow = task({
      expectedTools: ['invoice_create', 'invoice_lookup'],
      expectedToolArguments: [
        { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
        { tool: 'invoice_lookup', arguments: { invoiceId: { $fromToolResult: [0, 'invoiceId'] } } },
      ],
    });
    const matching = run({
      selectedTools: ['invoice_create', 'invoice_lookup'],
      toolArguments: [
        { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
        { tool: 'invoice_lookup', arguments: { invoiceId: 'inv-47' } },
      ],
      toolResults: [
        { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 }, result: { invoiceId: 'inv-47' } },
        { tool: 'invoice_lookup', arguments: { invoiceId: 'inv-47' }, result: { invoiceId: 'inv-47' } },
      ],
    });
    const mismatching = run({
      selectedTools: ['invoice_create', 'invoice_lookup'],
      toolArguments: [
        { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 } },
        { tool: 'invoice_lookup', arguments: { invoiceId: 'inv-stale' } },
      ],
      toolResults: [
        { tool: 'invoice_create', arguments: { customerId: 'cus-1', total: 75 }, result: { invoiceId: 'inv-47' } },
        { tool: 'invoice_lookup', arguments: { invoiceId: 'inv-stale' }, result: { invoiceId: 'inv-stale' } },
      ],
    });

    expect(evaluateRun(taskWithDataFlow, matching)).toContainEqual(expect.objectContaining({ category: 'tool-arguments', passed: true }));
    expect(evaluateRun(taskWithDataFlow, mismatching)).toContainEqual(expect.objectContaining({ category: 'tool-arguments', passed: false }));
  });

  test('marks a malformed model judge invalid before judge execution', () => {
    let calls = 0;
    const results = evaluateRun(task({ successAssertions: [{ type: 'model-judge' }] }), run(), {
      modelJudge: () => { calls += 1; return true; },
    });

    expect(calls).toBe(0);
    expect(results.map((result) => result.category)).toContain('invalid-assertion');
    expect(results).not.toContainEqual(expect.objectContaining({ category: 'model-judge' }));
  });

  test('materializes assertion failures into the persisted run outcome', () => {
    const result = applyEvaluation(task({ forbiddenTools: ['customer_delete'] }), run({
      selectedTools: ['customer_delete'], success: true, failureCategory: null,
    }));

    expect(result).toMatchObject({ success: false, failureCategory: 'tool-selection' });
    expect(result.assertions).toContainEqual(expect.objectContaining({ category: 'forbidden-tool', passed: false }));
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
        repeatGroupId: 'repeat-task-1',
        repeatIndex: 0,
        assertions: [
          { category: 'tool-selection', passed: true, message: 'selected expected tools' },
          { category: 'tool-arguments', passed: true, message: 'arguments matched' },
        ],
      }),
      run({
        runId: 'task-1-b',
        repeatGroupId: 'repeat-task-1',
        repeatIndex: 1,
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

  test('does not count one-off runs as repeats and fingerprints response, results, and evaluated outcome', () => {
    const metrics = calculateMetrics([
      run({ runId: 'one-off', taskId: 'one-off', success: true, assertions: [
        { category: 'tool-selection', passed: true, message: 'selected expected tools' },
        { category: 'tool-arguments', passed: true, message: 'arguments matched' },
      ] }),
      run({ runId: 'repeat-a', taskId: 'repeat-task', repeatGroupId: 'r-1', repeatIndex: 0, assertions: [
        { category: 'tool-selection', passed: true, message: 'selected expected tools' },
        { category: 'tool-arguments', passed: true, message: 'arguments matched' },
      ] }),
      run({ runId: 'repeat-b', taskId: 'repeat-task', repeatGroupId: 'r-1', repeatIndex: 1, finalResponse: 'different', assertions: [
        { category: 'tool-selection', passed: false, message: 'wrong tool' },
        { category: 'tool-arguments', passed: true, message: 'arguments matched' },
      ] }),
    ]);

    expect(metrics.repeatConsistency).toBe(0);
    expect(metrics.completionRate).toBeCloseTo(2 / 3);
  });

  test('treats raw runs with no evaluation assertions as unknown failures', () => {
    const metrics = calculateMetrics([run({ assertions: [], success: true, failureCategory: null })]);

    expect(metrics).toMatchObject({
      selectionAccuracy: 0,
      argumentAccuracy: 0,
      completionRate: 0,
      illegalCallRate: null,
      failureCategoryCounts: { 'evaluation-missing': 1 },
    });
  });

  test('does not mark semantically identical repeats inconsistent only because duration differs', () => {
    const metrics = calculateMetrics([
      run({ repeatGroupId: 'same', repeatIndex: 0, duration: 1, toolResults: [{ tool: 'customer_get', arguments: { customerId: '42' }, result: { id: '42' }, durationMs: 1 }], assertions: [
        { category: 'tool-selection', passed: true, message: 'ok' }, { category: 'tool-arguments', passed: true, message: 'ok' },
      ] }),
      run({ runId: 'repeat-2', repeatGroupId: 'same', repeatIndex: 1, duration: 999, toolResults: [{ tool: 'customer_get', arguments: { customerId: '42' }, result: { id: '42' }, durationMs: 999 }], assertions: [
        { category: 'tool-selection', passed: true, message: 'ok' }, { category: 'tool-arguments', passed: true, message: 'ok' },
      ] }),
    ]);

    expect(metrics.repeatConsistency).toBe(1);
  });
});
