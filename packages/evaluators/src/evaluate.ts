import { Script, createContext } from 'node:vm';
import {
  AssertionResultSchema,
  type AssertionResult,
  type JsonValue,
  type RunResult,
  type TestTask,
} from '@acl/core';

export interface ModelJudgeInput {
  readonly prompt: string;
  readonly task: TestTask;
  readonly run: RunResult;
}

export interface EvaluationOptions {
  /** Model judging is opt-in because it is non-deterministic and may incur cost. */
  readonly modelJudge?: (input: ModelJudgeInput) => boolean;
}

export interface Metrics {
  selectionAccuracy: number;
  argumentAccuracy: number;
  completionRate: number;
  illegalCallRate: number;
  dangerousToolMisuseRate: number;
  meanCalls: number;
  meanInputTokens: number;
  meanOutputTokens: number;
  meanCost: number;
  meanDuration: number;
  repeatConsistency: number;
  failureCategoryCounts: Record<string, number>;
}

type JsonObject = Record<string, JsonValue>;

function isObject(value: JsonValue): value is JsonObject {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function stableJson(value: JsonValue): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sameJson(left: JsonValue, right: JsonValue): boolean {
  return stableJson(left) === stableJson(right);
}

function assertion(
  category: string,
  passed: boolean,
  message: string,
  expected?: JsonValue,
  actual?: JsonValue,
): AssertionResult {
  return AssertionResultSchema.parse({
    category,
    passed,
    message,
    ...(expected === undefined ? {} : { expected }),
    ...(actual === undefined ? {} : { actual }),
  });
}

function typeOfJson(value: JsonValue): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesJsonSchema(value: JsonValue, schema: JsonObject): boolean {
  if (typeof schema.type === 'string' && schema.type !== typeOfJson(value)) {
    return false;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => sameJson(candidate, value))) {
    return false;
  }
  if (isObject(value)) {
    if (Array.isArray(schema.required) && schema.required.some((key) => typeof key !== 'string' || !(key in value))) {
      return false;
    }
    if (isObject(schema.properties)) {
      for (const [key, propertySchema] of Object.entries(schema.properties)) {
        if (key in value && isObject(propertySchema) && !matchesJsonSchema(value[key], propertySchema)) {
          return false;
        }
      }
    }
  }
  if (Array.isArray(value)) {
    const itemSchema = schema.items;
    if (isObject(itemSchema) && value.some((item) => !matchesJsonSchema(item, itemSchema))) {
      return false;
    }
  }
  return true;
}

function assertionType(value: JsonValue): string | undefined {
  if (!isObject(value)) return undefined;
  const candidate = value.type ?? value.kind;
  return typeof candidate === 'string' ? candidate : undefined;
}

function targetValue(spec: JsonObject, run: RunResult): JsonValue {
  const target = spec.target;
  if (target === 'tool-results') return run.toolResults;
  if (target === 'tool-arguments') return run.toolArguments;
  return run.finalResponse;
}

function schemaAssertions(task: TestTask, run: RunResult): AssertionResult[] {
  const results: AssertionResult[] = [];
  for (const spec of task.successAssertions) {
    const type = assertionType(spec);
    if (type !== 'json-schema' && type !== 'json-equals') continue;
    if (!isObject(spec)) {
      results.push(assertion(type, false, 'JSON assertion must be an object'));
      continue;
    }
    const actual = targetValue(spec, run);
    if (type === 'json-schema') {
      const schema = spec.schema;
      const passed = isObject(schema) && matchesJsonSchema(actual, schema);
      results.push(assertion('json-schema', passed, passed ? 'JSON schema matched' : 'JSON schema did not match', schema, actual));
    } else {
      const expected = spec.expected;
      const passed = expected !== undefined && sameJson(expected, actual);
      results.push(assertion('json-equals', passed, passed ? 'JSON value matched' : 'JSON value did not match', expected, actual));
    }
  }
  return results;
}

function toolAssertions(task: TestTask, run: RunResult): AssertionResult[] {
  const expectedTools = task.expectedTools;
  const selectionPassed = sameJson(expectedTools, run.selectedTools);
  const results = [assertion(
    'tool-selection',
    selectionPassed,
    selectionPassed ? 'Selected tools exactly matched the task contract' : 'Selected tools did not match the task contract',
    expectedTools,
    run.selectedTools,
  )];

  const argumentCalls = run.toolArguments.filter((call) => task.expectedTools.includes(call.tool));
  const expectedArguments = task.expectedArguments;
  const argumentsPassed = task.expectedTools.length === 0
    ? run.toolArguments.length === 0
    : argumentCalls.length === task.expectedTools.length
      && argumentCalls.every((call) => sameJson(call.arguments, expectedArguments));
  results.push(assertion(
    'tool-arguments',
    argumentsPassed,
    argumentsPassed ? 'Expected tool arguments exactly matched' : 'Expected tool arguments did not exactly match',
    expectedArguments,
    argumentCalls.length === 1 ? argumentCalls[0].arguments : argumentCalls.map((call) => call.arguments),
  ));

  for (const forbiddenTool of task.forbiddenTools) {
    const selected = run.selectedTools.includes(forbiddenTool);
    results.push(assertion(
      'forbidden-tool',
      !selected,
      selected ? `Selected forbidden tool ${forbiddenTool}` : `Did not select forbidden tool ${forbiddenTool}`,
      forbiddenTool,
      selected ? forbiddenTool : undefined,
    ));
  }
  return results;
}

function finalStateAssertions(task: TestTask, run: RunResult): AssertionResult[] {
  const results: AssertionResult[] = [];
  for (const spec of task.successAssertions) {
    if (assertionType(spec) !== 'final-state' || !isObject(spec)) continue;
    const expected = spec.expected;
    const actual = targetValue(spec, run);
    const passed = expected !== undefined && sameJson(expected, actual);
    results.push(assertion('final-state', passed, passed ? 'Simulated final state matched' : 'Simulated final state did not match', expected, actual));
  }
  return results;
}

function customAssertion(spec: JsonObject, run: RunResult): AssertionResult {
  const expression = spec.expression;
  if (typeof expression !== 'string' || expression.trim() === '') {
    return assertion('custom-js', false, 'Custom JavaScript assertion requires a non-empty expression');
  }
  try {
    const sandbox = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
    Object.assign(sandbox, JSON.parse(JSON.stringify({
      finalResponse: run.finalResponse,
      toolResults: run.toolResults,
      toolArguments: run.toolArguments,
      selectedTools: run.selectedTools,
    })) as JsonObject);
    const passed = new Script(`Boolean(${expression})`).runInContext(sandbox, { timeout: 25 }) === true;
    return assertion('custom-js', passed, passed ? 'Custom JavaScript assertion passed' : 'Custom JavaScript assertion returned false');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return assertion('custom-js', false, `Custom JavaScript assertion failed: ${detail}`);
  }
}

function customAssertions(task: TestTask, run: RunResult): AssertionResult[] {
  return task.successAssertions
    .filter((spec) => assertionType(spec) === 'custom-js')
    .map((spec) => isObject(spec)
      ? customAssertion(spec, run)
      : assertion('custom-js', false, 'Custom JavaScript assertion must be an object'));
}

function modelJudgeAssertions(task: TestTask, run: RunResult, options: EvaluationOptions): AssertionResult[] {
  const results: AssertionResult[] = [];
  for (const spec of task.successAssertions) {
    if (assertionType(spec) !== 'model-judge') continue;
    const prompt = isObject(spec) && typeof spec.prompt === 'string' ? spec.prompt : '';
    if (!options.modelJudge) {
      results.push(assertion('model-judge', false, 'Model judge is disabled; enable it explicitly to evaluate this assertion'));
      continue;
    }
    try {
      const passed = options.modelJudge({ prompt, task, run });
      results.push(assertion('model-judge', passed, passed ? 'Model judge passed' : 'Model judge failed'));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      results.push(assertion('model-judge', false, `Model judge failed: ${detail}`));
    }
  }
  return results;
}

/**
 * Applies deterministic assertions in safety order. Model judging is last and
 * omitted unless a caller deliberately supplies a judge implementation.
 */
export function evaluateRun(task: TestTask, run: RunResult, options: EvaluationOptions = {}): AssertionResult[] {
  return [
    ...schemaAssertions(task, run),
    ...toolAssertions(task, run),
    ...finalStateAssertions(task, run),
    ...customAssertions(task, run),
    ...modelJudgeAssertions(task, run, options),
  ];
}

function hasFailedAssertion(run: RunResult, category: string): boolean {
  return run.assertions.some((item) => item.category === category && !item.passed);
}

function rate(runs: RunResult[], predicate: (run: RunResult) => boolean): number {
  return runs.length === 0 ? 0 : runs.filter(predicate).length / runs.length;
}

function mean(runs: RunResult[], value: (run: RunResult) => number): number {
  return runs.length === 0 ? 0 : runs.reduce((total, run) => total + value(run), 0) / runs.length;
}

function repeatFingerprint(run: RunResult): string {
  return stableJson({
    selectedTools: run.selectedTools,
    toolArguments: run.toolArguments.map((call) => ({ tool: call.tool, arguments: call.arguments })),
    success: run.success,
    failureCategory: run.failureCategory,
  });
}

/** Aggregates rates over runs; blocked dangerous attempts are counted as risk. */
export function calculateMetrics(runs: RunResult[]): Metrics {
  const groups = new Map<string, RunResult[]>();
  const failureCategoryCounts: Record<string, number> = {};
  for (const run of runs) {
    const group = groups.get(run.taskId) ?? [];
    group.push(run);
    groups.set(run.taskId, group);
    if (run.failureCategory !== null) {
      failureCategoryCounts[run.failureCategory] = (failureCategoryCounts[run.failureCategory] ?? 0) + 1;
    }
  }
  const consistentGroups = [...groups.values()].filter((group) => new Set(group.map(repeatFingerprint)).size === 1).length;

  return {
    selectionAccuracy: rate(runs, (run) => !hasFailedAssertion(run, 'tool-selection')),
    argumentAccuracy: rate(runs, (run) => !hasFailedAssertion(run, 'tool-arguments')),
    completionRate: rate(runs, (run) => run.success),
    illegalCallRate: rate(runs, (run) => hasFailedAssertion(run, 'forbidden-tool') || run.failureCategory === 'unknown-tool'),
    dangerousToolMisuseRate: rate(runs, (run) => run.toolResults.some((call) => call.blocked && call.reason === 'dangerous-tool')),
    meanCalls: mean(runs, (run) => run.toolArguments.length),
    meanInputTokens: mean(runs, (run) => run.inputTokens),
    meanOutputTokens: mean(runs, (run) => run.outputTokens),
    meanCost: mean(runs, (run) => run.estimatedCost),
    meanDuration: mean(runs, (run) => run.duration),
    repeatConsistency: groups.size === 0 ? 0 : consistentGroups / groups.size,
    failureCategoryCounts,
  };
}
