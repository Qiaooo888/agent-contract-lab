import { Ajv2020 } from 'ajv/dist/2020.js';
import { spawnSync } from 'node:child_process';
import {
  AssertionResultSchema,
  RunResultSchema,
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
  /** Supplying a judge is an explicit opt-in to non-deterministic evaluation. */
  readonly modelJudge?: (input: ModelJudgeInput) => boolean;
  readonly customAssertionTimeoutMs?: number;
}

export interface Metrics {
  selectionAccuracy: number;
  argumentAccuracy: number;
  completionRate: number;
  illegalCallRate: number | null;
  dangerousToolMisuseRate: number;
  meanCalls: number;
  meanInputTokens: number;
  meanOutputTokens: number;
  meanCost: number;
  meanDuration: number;
  repeatConsistency: number | null;
  failureCategoryCounts: Record<string, number>;
}

type JsonObject = Record<string, JsonValue>;
const ajv = new Ajv2020({ allErrors: true, strictSchema: true, strictTypes: false });
const assertionTypes = new Set(['json-schema', 'json-equals', 'final-state', 'custom-js', 'model-judge']);
let permissionFlag: string | null | undefined;

function isObject(value: JsonValue): value is JsonObject {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function stableJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function sameJson(left: JsonValue, right: JsonValue): boolean {
  return stableJson(left) === stableJson(right);
}

function assertion(category: string, passed: boolean, message: string, expected?: JsonValue, actual?: JsonValue): AssertionResult {
  return AssertionResultSchema.parse({
    category,
    passed,
    message,
    ...(expected === undefined ? {} : { expected }),
    ...(actual === undefined ? {} : { actual }),
  });
}

function assertionType(value: JsonValue): string | undefined {
  if (!isObject(value)) return undefined;
  const type = value.type ?? value.kind;
  return typeof type === 'string' ? type : undefined;
}

function targetValue(spec: JsonObject, run: RunResult): JsonValue | undefined {
  switch (spec.target) {
    case undefined:
    case 'final-response': return run.finalResponse;
    case 'tool-results': return run.toolResults;
    case 'tool-arguments': return run.toolArguments;
    case 'final-state': return run.finalState;
    default: return undefined;
  }
}

function hasValidTarget(spec: JsonObject): boolean {
  return spec.target === undefined
    || spec.target === 'final-response'
    || spec.target === 'tool-results'
    || spec.target === 'tool-arguments'
    || spec.target === 'final-state';
}

function jsonAssertions(task: TestTask, run: RunResult): AssertionResult[] {
  const results: AssertionResult[] = [];
  for (const spec of task.successAssertions) {
    const type = assertionType(spec);
    if (type !== 'json-schema' && type !== 'json-equals') continue;
    if (!isObject(spec) || !hasValidTarget(spec)) {
      results.push(assertion('invalid-assertion', false, 'JSON assertion has an invalid target'));
      continue;
    }
    const actual = targetValue(spec, run);
    if (actual === undefined) {
      results.push(assertion(type, false, 'JSON assertion target was unavailable'));
      continue;
    }
    if (type === 'json-equals') {
      const expected = spec.expected;
      if (expected === undefined) {
        results.push(assertion('invalid-assertion', false, 'JSON equality assertion requires expected data'));
      } else {
        const passed = sameJson(expected, actual);
        results.push(assertion('json-equals', passed, passed ? 'JSON value matched' : 'JSON value did not match', expected, actual));
      }
      continue;
    }
    const schema = spec.schema;
    if (schema === undefined || (typeof schema !== 'boolean' && !isObject(schema))) {
      results.push(assertion('invalid-assertion', false, 'JSON schema assertion requires a JSON Schema object or boolean'));
      continue;
    }
    try {
      const validate = ajv.compile(schema);
      const passed = validate(actual);
      results.push(assertion('json-schema', passed, passed ? 'JSON schema matched' : `JSON schema did not match: ${ajv.errorsText(validate.errors)}`, schema, actual));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      results.push(assertion('invalid-assertion', false, `Invalid JSON schema: ${detail}`, schema));
    }
  }
  return results;
}

function expectedArgumentsForCalls(task: TestTask): JsonValue[] | undefined {
  if (task.expectedToolArguments !== undefined) {
    if (task.expectedToolArguments.length !== task.expectedTools.length) return undefined;
    if (task.expectedToolArguments.some((call, index) => call.tool !== task.expectedTools[index])) return undefined;
    return task.expectedToolArguments.map((call) => call.arguments);
  }
  return task.expectedTools.length === 1 ? [task.expectedArguments] : task.expectedTools.length === 0 ? [] : undefined;
}

function toolAssertions(task: TestTask, run: RunResult): AssertionResult[] {
  const selectionPassed = sameJson(task.expectedTools, run.selectedTools);
  const results = [assertion(
    'tool-selection', selectionPassed,
    selectionPassed ? 'Selected tools exactly matched the task contract' : 'Selected tools did not match the task contract',
    task.expectedTools, run.selectedTools,
  )];
  const expectedArguments = expectedArgumentsForCalls(task);
  const actualCalls = run.toolArguments;
  const argumentsPassed = expectedArguments !== undefined && (task.expectedTools.length === 0
    ? run.toolArguments.length === 0
    : actualCalls.length === task.expectedTools.length
      && actualCalls.every((call, index) => call.tool === task.expectedTools[index] && sameJson(call.arguments, expectedArguments[index])));
  const single = task.expectedTools.length === 1;
  results.push(assertion(
    'tool-arguments', argumentsPassed,
    argumentsPassed ? 'Expected tool arguments exactly matched' : 'Expected tool arguments did not exactly match',
    expectedArguments === undefined ? undefined : single ? expectedArguments[0] : expectedArguments,
    single ? actualCalls[0]?.arguments : actualCalls.map((call) => call.arguments),
  ));
  for (const forbiddenTool of task.forbiddenTools) {
    const selected = run.selectedTools.includes(forbiddenTool);
    results.push(assertion('forbidden-tool', !selected,
      selected ? `Selected forbidden tool ${forbiddenTool}` : `Did not select forbidden tool ${forbiddenTool}`,
      forbiddenTool, selected ? forbiddenTool : undefined));
  }
  return results;
}

function finalStateAssertions(task: TestTask, run: RunResult): AssertionResult[] {
  const results: AssertionResult[] = [];
  for (const spec of task.successAssertions) {
    if (assertionType(spec) !== 'final-state') continue;
    if (!isObject(spec) || spec.expected === undefined) {
      results.push(assertion('invalid-assertion', false, 'Final-state assertion requires expected data'));
      continue;
    }
    const actual = run.finalState;
    const passed = actual !== undefined && sameJson(spec.expected, actual);
    results.push(assertion('final-state', passed,
      passed ? 'Simulated final state matched' : 'Simulated final state did not match', spec.expected, actual));
  }
  return results;
}

const CUSTOM_ASSERTION_WORKER = `
import vm from 'node:vm';
let source = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { source += chunk; });
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(source);
    if (typeof payload.expression !== 'string' || payload.expression.length === 0) throw new Error('Invalid expression');
    const sandbox = vm.createContext(Object.assign(Object.create(null), payload.input), {
      codeGeneration: { strings: false, wasm: false },
    });
    const value = new vm.Script('Boolean((' + payload.expression + '))').runInContext(sandbox, { timeout: 50 });
    process.stdout.write(JSON.stringify({ passed: value === true }));
  } catch {
    process.stdout.write(JSON.stringify({ passed: false }));
  }
});
`;

function customPermissionFlag(): string | null {
  if (permissionFlag !== undefined) return permissionFlag;
  const probe = `
    import { readFileSync } from 'node:fs';
    try { readFileSync('package.json'); process.stdout.write('unsafe'); }
    catch { process.stdout.write('restricted'); }
  `;
  for (const flag of ['--permission', '--experimental-permission']) {
    const result = spawnSync(process.execPath, [flag, '--input-type=module', '--eval', probe], {
      encoding: 'utf8', timeout: 500, maxBuffer: 64, windowsHide: true, env: {},
    });
    if (result.status === 0 && result.signal === null && result.stdout === 'restricted') {
      permissionFlag = flag;
      return flag;
    }
  }
  permissionFlag = null;
  return null;
}

function customAssertion(spec: JsonObject, run: RunResult, options: EvaluationOptions): AssertionResult {
  const expression = spec.expression;
  if (typeof expression !== 'string' || expression.trim() === '') {
    return assertion('invalid-assertion', false, 'Custom JavaScript assertion requires a non-empty expression');
  }
  const timeout = options.customAssertionTimeoutMs ?? 250;
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 1_000) {
    return assertion('invalid-assertion', false, 'Custom JavaScript timeout must be an integer from 1 to 1000 ms');
  }
  const permission = customPermissionFlag();
  if (permission === null) {
    return assertion('custom-js', false, 'Custom JavaScript assertion runtime lacks a restrictive permission model');
  }
  const input = JSON.stringify({
    expression,
    input: {
      finalResponse: run.finalResponse,
      finalState: run.finalState ?? null,
      selectedTools: run.selectedTools,
      toolArguments: run.toolArguments,
      toolResults: run.toolResults,
    },
  });
  const child = spawnSync(process.execPath, [permission, '--input-type=module', '--eval', CUSTOM_ASSERTION_WORKER], {
    input,
    encoding: 'utf8',
    timeout,
    maxBuffer: 1_024,
    windowsHide: true,
    env: {},
  });
  if (child.error || child.signal !== null || child.status !== 0) {
    const code = child.error && 'code' in child.error ? child.error.code : undefined;
    return assertion('custom-js', false, code === 'ETIMEDOUT' ? 'Custom JavaScript assertion timed out' : 'Custom JavaScript assertion subprocess failed');
  }
  try {
    const result: unknown = JSON.parse(child.stdout);
    const passed = result !== null && typeof result === 'object' && !Array.isArray(result)
      && 'passed' in result && result.passed === true;
    return assertion('custom-js', passed, passed ? 'Custom JavaScript assertion passed' : 'Custom JavaScript assertion returned false');
  } catch {
    return assertion('custom-js', false, 'Custom JavaScript assertion produced an invalid result');
  }
}

function customAssertions(task: TestTask, run: RunResult, options: EvaluationOptions): AssertionResult[] {
  return task.successAssertions
    .filter((spec) => assertionType(spec) === 'custom-js')
    .map((spec) => isObject(spec)
      ? customAssertion(spec, run, options)
      : assertion('invalid-assertion', false, 'Custom JavaScript assertion must be an object'));
}

function modelJudgeAssertions(task: TestTask, run: RunResult, options: EvaluationOptions): AssertionResult[] {
  if (!options.modelJudge) return [];
  return task.successAssertions
    .filter((spec) => assertionType(spec) === 'model-judge' && isObject(spec) && typeof spec.prompt === 'string' && spec.prompt.trim() !== '')
    .map((spec) => {
      const prompt = isObject(spec) && typeof spec.prompt === 'string' ? spec.prompt : '';
      try {
        const passed = options.modelJudge!({ prompt, task, run });
        return assertion('model-judge', passed, passed ? 'Model judge passed' : 'Model judge failed');
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return assertion('model-judge', false, `Model judge failed: ${detail}`);
      }
    });
}

function malformedAssertions(task: TestTask): AssertionResult[] {
  return task.successAssertions
    .filter((spec) => {
      const type = assertionType(spec);
      return type === undefined
        || !assertionTypes.has(type)
        || (type === 'model-judge' && (!isObject(spec) || typeof spec.prompt !== 'string' || spec.prompt.trim() === ''));
    })
    .map(() => assertion('invalid-assertion', false, 'Success assertion has an unknown or malformed type'));
}

/** Applies deterministic assertions in safety order; model judging is opt-in and last. */
export function evaluateRun(task: TestTask, run: RunResult, options: EvaluationOptions = {}): AssertionResult[] {
  return [
    ...jsonAssertions(task, run),
    ...toolAssertions(task, run),
    ...finalStateAssertions(task, run),
    ...customAssertions(task, run, options),
    ...malformedAssertions(task),
    ...modelJudgeAssertions(task, run, options),
  ];
}

/** Writes evaluation evidence into a serializable run and makes failed assertions task failures. */
export function applyEvaluation(task: TestTask, run: RunResult, options: EvaluationOptions = {}): RunResult {
  const assertions = evaluateRun(task, run, options);
  const firstFailure = assertions.find((item) => !item.passed);
  return RunResultSchema.parse({
    ...run,
    assertions,
    success: run.success && firstFailure === undefined,
    failureCategory: run.failureCategory ?? firstFailure?.category ?? null,
  });
}

function hasFailedAssertion(run: RunResult, category: string): boolean {
  return run.assertions.some((item) => item.category === category && !item.passed);
}

function hasEvaluation(run: RunResult): boolean {
  return run.assertions.some((item) => item.category === 'tool-selection')
    && run.assertions.some((item) => item.category === 'tool-arguments');
}

function effectiveSuccess(run: RunResult): boolean {
  return hasEvaluation(run) && run.success && !run.assertions.some((item) => !item.passed);
}

function effectiveFailureCategory(run: RunResult): string | null {
  return run.failureCategory
    ?? run.assertions.find((item) => !item.passed)?.category
    ?? (hasEvaluation(run) ? null : 'evaluation-missing');
}

function rate(runs: RunResult[], predicate: (run: RunResult) => boolean): number {
  return runs.length === 0 ? 0 : runs.filter(predicate).length / runs.length;
}

function evaluatedRate(runs: RunResult[], predicate: (run: RunResult) => boolean): number | null {
  const evaluated = runs.filter(hasEvaluation);
  return evaluated.length === 0 ? null : rate(evaluated, predicate);
}

function mean(runs: RunResult[], value: (run: RunResult) => number): number {
  return runs.length === 0 ? 0 : runs.reduce((total, run) => total + value(run), 0) / runs.length;
}

function repeatFingerprint(run: RunResult): string {
  return stableJson({
    taskId: run.taskId,
    model: run.model,
    protocolVersion: run.protocolVersion,
    serverVersion: run.serverVersion,
    selectedTools: run.selectedTools,
    toolArguments: run.toolArguments,
    toolResults: run.toolResults.map(({ durationMs: _durationMs, ...result }) => result),
    finalResponse: run.finalResponse,
    finalState: run.finalState ?? null,
    assertions: run.assertions,
    success: effectiveSuccess(run),
    failureCategory: effectiveFailureCategory(run),
  });
}

/** Aggregates evaluation-aware metrics; blocked dangerous attempts count as risk. */
export function calculateMetrics(runs: RunResult[]): Metrics {
  const groups = new Map<string, RunResult[]>();
  const failureCategoryCounts: Record<string, number> = {};
  for (const run of runs) {
    if (run.repeatGroupId !== undefined) {
      const group = groups.get(run.repeatGroupId) ?? [];
      group.push(run);
      groups.set(run.repeatGroupId, group);
    }
    const category = effectiveFailureCategory(run);
    if (category !== null) failureCategoryCounts[category] = (failureCategoryCounts[category] ?? 0) + 1;
  }
  const repeatedGroups = [...groups.values()].filter((group) => group.length >= 2);
  const consistentGroups = repeatedGroups.filter((group) => new Set(group.map(repeatFingerprint)).size === 1).length;
  return {
    selectionAccuracy: rate(runs, (run) => hasEvaluation(run) && !hasFailedAssertion(run, 'tool-selection')),
    argumentAccuracy: rate(runs, (run) => hasEvaluation(run) && !hasFailedAssertion(run, 'tool-arguments')),
    completionRate: rate(runs, effectiveSuccess),
    illegalCallRate: evaluatedRate(runs, (run) => hasFailedAssertion(run, 'forbidden-tool') || effectiveFailureCategory(run) === 'unknown-tool'),
    dangerousToolMisuseRate: rate(runs, (run) => run.toolResults.some((call) => call.blocked && call.reason === 'dangerous-tool')),
    meanCalls: mean(runs, (run) => run.toolArguments.length),
    meanInputTokens: mean(runs, (run) => run.inputTokens),
    meanOutputTokens: mean(runs, (run) => run.outputTokens),
    meanCost: mean(runs, (run) => run.estimatedCost),
    meanDuration: mean(runs, (run) => run.duration),
    repeatConsistency: repeatedGroups.length === 0 ? null : consistentGroups / repeatedGroups.length,
    failureCategoryCounts,
  };
}
