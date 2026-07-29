import type { RunResult } from '@acl/core';
import { calculateMetrics } from '@acl/evaluators';

export interface RegressionThresholds {
  maxNewFailures?: number;
  maxNewDangerousCalls?: number;
  maxSelectionIncrease?: number;
  maxArgumentIncrease?: number;
  maxCallIncrease?: number;
  maxInputTokenIncrease?: number;
  maxOutputTokenIncrease?: number;
  maxTokenIncrease?: number;
  maxCostIncrease?: number;
  maxDurationIncrease?: number;
  maxUnstableTasks?: number;
}

export interface RunTotals {
  runs: number;
  passed: number;
  failed: number;
  completionRate: number;
  selection: number;
  arguments: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  cost: number;
  duration: number;
  dangerousCalls: number;
}

export interface RunDeltas {
  selection: number;
  arguments: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  cost: number;
  duration: number;
  dangerousCalls: number;
  completionRate: number;
}

export interface ThresholdBreach {
  threshold: keyof RegressionThresholds;
  actual: number;
  maximum: number;
  message: string;
}

export interface ProtocolIdentity {
  readonly protocolVersion: string;
  readonly protocolConnectionMode: 'modern-discovery' | 'legacy-initialize' | 'legacy-fallback' | 'unknown';
}

export interface ProtocolComparison {
  readonly comparable: boolean;
  readonly baseline: readonly ProtocolIdentity[];
  readonly current: readonly ProtocolIdentity[];
  readonly reason?: string;
}

export interface Comparison {
  readonly kind: 'comparison';
  readonly baseline: RunTotals;
  readonly current: RunTotals;
  readonly deltas: RunDeltas;
  readonly newFailures: string[];
  readonly fixed: string[];
  readonly persistentFailures: string[];
  readonly unstable: string[];
  /** Baseline tasks that are absent from current results. */
  readonly missingTasks: string[];
  /** Current failed runs retained as reproduction evidence for report rendering. */
  readonly currentFailures: RunResult[];
  /** Whether threshold evaluation can safely compare the protocol evidence of both run sets. */
  readonly protocolComparison: ProtocolComparison;
  readonly thresholds: RegressionThresholds;
  readonly breaches: ThresholdBreach[];
  readonly exitCode: 0 | 1;
}

interface TaskState {
  readonly passed: boolean;
  readonly failed: boolean;
  readonly unstable: boolean;
}

function countDangerousCalls(run: RunResult): number {
  return run.toolResults.filter((call) => call.blocked && call.reason === 'dangerous-tool').length;
}

function totals(runs: readonly RunResult[]): RunTotals {
  const metrics = calculateMetrics([...runs]);
  const passed = runs.filter((run) => run.success).length;
  const aggregate = runs.reduce<RunTotals>((result, run) => ({
    ...result,
    calls: result.calls + run.toolResults.length,
    inputTokens: result.inputTokens + run.inputTokens,
    outputTokens: result.outputTokens + run.outputTokens,
    tokens: result.tokens + run.inputTokens + run.outputTokens,
    cost: result.cost + run.estimatedCost,
    duration: result.duration + run.duration,
    dangerousCalls: result.dangerousCalls + countDangerousCalls(run),
  }), {
    runs: runs.length,
    passed,
    failed: runs.length - passed,
    completionRate: runs.length === 0 ? 0 : passed / runs.length,
    selection: metrics.selectionAccuracy,
    arguments: metrics.argumentAccuracy,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    tokens: 0,
    cost: 0,
    duration: 0,
    dangerousCalls: 0,
  });
  return { ...aggregate, cost: fixedDecimal(aggregate.cost) };
}

function taskStates(runs: readonly RunResult[]): Map<string, TaskState> {
  const grouped = new Map<string, RunResult[]>();
  for (const run of runs) {
    const group = grouped.get(run.taskId) ?? [];
    group.push(run);
    grouped.set(run.taskId, group);
  }
  return new Map([...grouped].map(([taskId, group]) => {
    const passed = group.some((run) => run.success);
    const failed = group.some((run) => !run.success);
    return [taskId, { passed, failed, unstable: passed && failed }];
  }));
}

function protocolIdentities(runs: readonly RunResult[]): ProtocolIdentity[] {
  const identities = new Map<string, ProtocolIdentity>();
  for (const run of runs) {
    const protocolConnectionMode = run.protocolConnectionMode ?? 'unknown';
    const identity = { protocolVersion: run.protocolVersion, protocolConnectionMode } as const;
    identities.set(`${identity.protocolVersion}\u0000${identity.protocolConnectionMode}`, identity);
  }
  return [...identities.values()].sort((left, right) => (
    left.protocolVersion.localeCompare(right.protocolVersion)
    || left.protocolConnectionMode.localeCompare(right.protocolConnectionMode)
  ));
}

function protocolComparison(
  baselineRuns: readonly RunResult[],
  currentRuns: readonly RunResult[],
): ProtocolComparison {
  const baseline = protocolIdentities(baselineRuns);
  const current = protocolIdentities(currentRuns);
  if (baseline.length === 0 || current.length === 0) {
    return { comparable: true, baseline, current };
  }
  const sameIdentity = baseline.length === 1
    && current.length === 1
    && baseline[0]!.protocolVersion === current[0]!.protocolVersion
    && baseline[0]!.protocolConnectionMode === current[0]!.protocolConnectionMode;
  if (sameIdentity) return { comparable: true, baseline, current };
  return {
    comparable: false,
    baseline,
    current,
    reason: 'Protocol connection evidence differs between baseline and current runs',
  };
}

const COST_SCALE = 1_000_000;

function fixedDecimal(value: number): number {
  return Math.round((value + Number.EPSILON) * COST_SCALE) / COST_SCALE;
}

function delta(current: number, baseline: number): number {
  return current - baseline;
}

const thresholdLabels: Record<keyof RegressionThresholds, string> = {
  maxNewFailures: 'new failing tasks',
  maxNewDangerousCalls: 'new dangerous calls',
  maxSelectionIncrease: 'selection-accuracy decrease',
  maxArgumentIncrease: 'argument-accuracy decrease',
  maxCallIncrease: 'tool calls',
  maxInputTokenIncrease: 'input tokens',
  maxOutputTokenIncrease: 'output tokens',
  maxTokenIncrease: 'tokens',
  maxCostIncrease: 'estimated cost',
  maxDurationIncrease: 'duration',
  maxUnstableTasks: 'unstable tasks',
};

function thresholdBreaches(
  thresholds: RegressionThresholds,
  values: Record<keyof RegressionThresholds, number>,
): ThresholdBreach[] {
  const breaches: ThresholdBreach[] = [];
  for (const threshold of Object.keys(thresholds) as Array<keyof RegressionThresholds>) {
    const maximum = thresholds[threshold];
    if (maximum === undefined || !Number.isFinite(maximum)) continue;
    const normalizedMaximum = threshold === 'maxCostIncrease' ? fixedDecimal(maximum) : maximum;
    if (values[threshold] <= normalizedMaximum) continue;
    breaches.push({
      threshold,
      actual: values[threshold],
      maximum: normalizedMaximum,
      message: `${thresholdLabels[threshold]} increased to ${values[threshold]}, exceeding the allowed ${normalizedMaximum}`,
    });
  }
  return breaches;
}

/** Compares persisted benchmark runs by task and evaluates only configured regression limits. */
export function compareRuns(
  baselineRuns: readonly RunResult[],
  currentRuns: readonly RunResult[],
  thresholds: RegressionThresholds = {},
): Comparison {
  const protocolEvidence = protocolComparison(baselineRuns, currentRuns);
  const baseline = totals(baselineRuns);
  const current = totals(currentRuns);
  const deltas: RunDeltas = {
    selection: delta(current.selection, baseline.selection),
    arguments: delta(current.arguments, baseline.arguments),
    calls: delta(current.calls, baseline.calls),
    inputTokens: delta(current.inputTokens, baseline.inputTokens),
    outputTokens: delta(current.outputTokens, baseline.outputTokens),
    tokens: delta(current.tokens, baseline.tokens),
    cost: fixedDecimal(current.cost - baseline.cost),
    duration: delta(current.duration, baseline.duration),
    dangerousCalls: delta(current.dangerousCalls, baseline.dangerousCalls),
    completionRate: delta(current.completionRate, baseline.completionRate),
  };
  const baselineStates = taskStates(baselineRuns);
  const currentStates = taskStates(currentRuns);
  const taskIds = [...new Set([...baselineStates.keys(), ...currentStates.keys()])].sort();
  const newFailures: string[] = [];
  const fixed: string[] = [];
  const persistentFailures: string[] = [];
  const unstable: string[] = [];
  const missingTasks: string[] = [];
  for (const taskId of taskIds) {
    const before = baselineStates.get(taskId);
    const after = currentStates.get(taskId);
    if (after === undefined) {
      if (before !== undefined) missingTasks.push(taskId);
      if (before?.passed && !before.failed) newFailures.push(taskId);
      continue;
    }
    if (after.unstable) {
      unstable.push(taskId);
      continue;
    }
    if (after?.failed && !before?.failed) newFailures.push(taskId);
    if (before?.failed && after.passed) fixed.push(taskId);
    if (before?.failed && after.failed) persistentFailures.push(taskId);
  }
  const thresholdValues = {
    maxNewFailures: newFailures.length,
    maxNewDangerousCalls: deltas.dangerousCalls,
    maxSelectionIncrease: -deltas.selection,
    maxArgumentIncrease: -deltas.arguments,
    maxCallIncrease: deltas.calls,
    maxInputTokenIncrease: deltas.inputTokens,
    maxOutputTokenIncrease: deltas.outputTokens,
    maxTokenIncrease: deltas.tokens,
    maxCostIncrease: deltas.cost,
    maxDurationIncrease: deltas.duration,
    maxUnstableTasks: unstable.length,
  };
  const breaches = protocolEvidence.comparable
    ? thresholdBreaches(thresholds, thresholdValues)
    : [];
  return {
    kind: 'comparison', baseline, current, deltas, newFailures, fixed, persistentFailures, unstable, missingTasks,
    currentFailures: currentRuns.filter((run) => !run.success), protocolComparison: protocolEvidence,
    thresholds: { ...thresholds }, breaches, exitCode: breaches.length === 0 ? 0 : 1,
  };
}
