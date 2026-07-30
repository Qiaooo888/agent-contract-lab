import { describe, expect, test } from 'vitest';
import {
  AssertionResultSchema,
  FindingSchema,
  NormalizedToolSchema,
  RunResultSchema,
  TestTaskSchema,
  ToolCallSchema,
} from '@acl/core';

const tool = {
  name: 'lookup',
  title: 'Lookup customer',
  description: 'Finds one customer by identifier.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  outputSchema: { type: 'object' },
  annotations: { readOnlyHint: true },
  sourceProtocolVersion: '2025-11-25',
  transport: 'stdio' as const,
  serverIdentifier: 'fixture-server',
  contractHash: 'abc123',
};

const toolCall = {
  tool: 'lookup',
  arguments: { id: 'customer-1' },
  result: { id: 'customer-1', active: true },
  blocked: false,
  sensitiveFields: [],
};

const task = {
  id: 'customer-lookup',
  prompt: 'Find customer customer-1.',
  setup: { customers: [{ id: 'customer-1' }] },
  tags: ['simple'],
  riskLevel: 'safe' as const,
  expectedTools: ['lookup'],
  expectedArguments: { id: 'customer-1' },
  forbiddenTools: ['customer_delete'],
  successAssertions: [{ category: 'response', equals: { id: 'customer-1' } }],
  timeout: 5_000,
};

const assertion = {
  category: 'selected-tool',
  passed: true,
  message: 'Selected lookup.',
  expected: ['lookup'],
  actual: ['lookup'],
};

const run = {
  runId: 'run-1',
  taskId: 'customer-lookup',
  model: 'deterministic',
  modelConfiguration: { temperature: 0 },
  protocolVersion: '2025-11-25',
  serverVersion: '1.0.0',
  selectedTools: ['lookup'],
  toolArguments: [toolCall],
  toolResults: [toolCall],
  finalResponse: { id: 'customer-1' },
  assertions: [assertion],
  success: true,
  failureCategory: null,
  duration: 42,
  inputTokens: 11,
  outputTokens: 7,
  estimatedCost: 0,
  startedAt: '2026-07-26T00:00:00.000Z',
};

const finding = {
  ruleId: 'description-missing',
  severity: 'high' as const,
  tool: 'lookup',
  evidence: { description: null },
  explanation: 'The tool does not describe its behavior.',
  suggestedFix: 'Add a description that states the behavior and result.',
  confidence: 0.95,
};

describe('normalized core contracts', () => {
  test('rejects a normalized tool without its transport', () => {
    expect(() => NormalizedToolSchema.parse({ name: 'lookup' })).toThrow();
  });

  test('parses a fully normalized serializable tool contract', () => {
    expect(NormalizedToolSchema.parse(tool)).toMatchObject({
      name: 'lookup',
      transport: 'stdio',
      annotations: { readOnlyHint: true },
    });
  });

  test('requires prompt and complete execution instructions for a test task', () => {
    expect(TestTaskSchema.parse(task)).toMatchObject({
      prompt: 'Find customer customer-1.',
      setup: { customers: [{ id: 'customer-1' }] },
      timeout: 5_000,
    });
    expect(TestTaskSchema.safeParse({ ...task, prompt: undefined, goal: 'obsolete' })).toMatchObject({ success: false });
  });

  test('parses a tool call and its structured assertion result', () => {
    expect(ToolCallSchema.parse(toolCall)).toMatchObject({ tool: 'lookup' });
    expect(AssertionResultSchema.parse(assertion)).toMatchObject({ passed: true });
  });

  test('requires complete reproducibility metadata for a run result', () => {
    expect(RunResultSchema.parse(run)).toMatchObject({
      runId: 'run-1',
      protocolVersion: '2025-11-25',
      finalResponse: { id: 'customer-1' },
      duration: 42,
    });
    const { taskId: _taskId, ...withoutTaskId } = run;
    expect(RunResultSchema.safeParse(withoutTaskId)).toMatchObject({ success: false });
  });

  test('preserves optional simulated state and repeat identity in a run record', () => {
    const parsed = RunResultSchema.parse({
      ...run,
      finalState: { customer: { id: '42', deleted: false } },
      repeatGroupId: 'benchmark-run-1',
      repeatIndex: 0,
    });

    expect(parsed).toMatchObject({
      finalState: { customer: { id: '42', deleted: false } },
      repeatGroupId: 'benchmark-run-1',
      repeatIndex: 0,
    });
  });

  test('accepts optional JSON-safe task lifecycle evidence without changing legacy records', () => {
    const legacy = RunResultSchema.parse(run);
    const withTaskEvidence = RunResultSchema.parse({
      ...run,
      taskEvidence: {
        taskId: 'server-task-1',
        stateTransitions: ['working', 'input_required', 'completed'],
        cancellationRequested: false,
        cancellationAcknowledged: false,
        finalResult: { approved: true },
      },
    });

    expect(legacy.taskEvidence).toBeUndefined();
    expect(withTaskEvidence.taskEvidence).toEqual({
      taskId: 'server-task-1',
      stateTransitions: ['working', 'input_required', 'completed'],
      cancellationRequested: false,
      cancellationAcknowledged: false,
      finalResult: { approved: true },
    });
  });

  test('rejects non-JSON-safe task lifecycle evidence', () => {
    const parsed = RunResultSchema.safeParse({
      ...run,
      taskEvidence: {
        taskId: 'server-task-1',
        stateTransitions: ['working'],
        cancellationRequested: false,
        cancellationAcknowledged: false,
        finalResult: { unsafe: undefined },
      },
    });

    expect(parsed.success).toBe(false);
  });

  test('uses the seven required finding fields', () => {
    expect(FindingSchema.parse(finding)).toEqual(finding);
    expect(FindingSchema.safeParse({ ...finding, confidence: 1.1 })).toMatchObject({ success: false });
  });
});

describe('JSON serializability', () => {
  const invalidValues = [undefined, () => undefined, Symbol('invalid'), Number.NaN, Number.POSITIVE_INFINITY, 1n];
  const schemas = [
    ['normalized tool', NormalizedToolSchema, () => ({ ...tool, annotations: { invalid: undefined } })],
    ['tool call', ToolCallSchema, () => ({ ...toolCall, arguments: { invalid: undefined } })],
    ['test task', TestTaskSchema, () => ({ ...task, goal: 'obsolete', setup: { invalid: undefined } })],
    ['run result', RunResultSchema, () => ({ ...run, taskId: 'obsolete', modelConfiguration: { invalid: undefined } })],
    ['finding', FindingSchema, () => ({ ...finding, category: 'obsolete', message: 'obsolete', remediation: 'obsolete', evidence: { invalid: undefined } })],
    ['assertion result', AssertionResultSchema, () => ({ ...assertion, expected: { invalid: undefined } })],
  ] as const;

  test.each(schemas)('%s rejects recursively non-JSON values', (_name, schema, createValue) => {
    for (const invalid of invalidValues) {
      const value = createValue();
      const target = value as { annotations?: object; arguments?: object; setup?: object; modelConfiguration?: object; evidence?: object; expected?: object };
      if ('annotations' in target) target.annotations = { invalid };
      if ('arguments' in target) target.arguments = { invalid };
      if ('setup' in target) target.setup = { invalid };
      if ('modelConfiguration' in target) target.modelConfiguration = { invalid };
      if ('evidence' in target) target.evidence = { invalid };
      if ('expected' in target) target.expected = { invalid };

      expect(schema.safeParse(value).success).toBe(false);
    }
  });

  test('rejects arrays with an own non-index property', () => {
    const values = ['customer-1'];
    Object.defineProperty(values, '4294967295', { enumerable: true, value: 'ignored-by-json-array-serialization' });

    expect(ToolCallSchema.safeParse({ ...toolCall, arguments: { values } })).toMatchObject({ success: false });
  });
});
