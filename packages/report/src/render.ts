import { redactRunResult, type JsonValue, type RunResult } from '@acl/core';
import type { Comparison } from '@acl/regression';

export type ReportInput = RunResult | readonly RunResult[] | Comparison;

function isComparison(value: ReportInput): value is Comparison {
  return !Array.isArray(value) && 'kind' in value && value.kind === 'comparison';
}

function runsFor(input: ReportInput): readonly RunResult[] {
  if (isComparison(input)) return [];
  return Array.isArray(input) ? input as readonly RunResult[] : [input as RunResult];
}

function sensitiveFields(runs: readonly RunResult[]): ReadonlySet<string> {
  return new Set(runs.flatMap((run) => [
    ...run.toolArguments.flatMap((call) => call.sensitiveFields),
    ...run.toolResults.flatMap((call) => call.sensitiveFields),
  ]));
}

function redactRun(run: RunResult, fields: ReadonlySet<string>): RunResult {
  return redactRunResult(run, { sensitiveFields: fields });
}

function redactComparison(comparison: Comparison): Comparison {
  const fields = sensitiveFields(comparison.currentFailures);
  return {
    ...comparison,
    currentFailures: comparison.currentFailures.map((run) => redactRun(run, fields)),
  };
}

function reportData(input: ReportInput): JsonValue {
  if (isComparison(input)) return redactComparison(input) as unknown as JsonValue;
  const sourceRuns = runsFor(input);
  const fields = sensitiveFields(sourceRuns);
  const runs = sourceRuns.map((run) => redactRun(run, fields));
  return Array.isArray(input) ? runs as unknown as JsonValue : runs[0] as unknown as JsonValue;
}

/** Returns pretty, machine-readable JSON while redacting marked call fields at every nesting level. */
export function renderJson(input: ReportInput): string {
  return JSON.stringify(reportData(input), null, 2);
}

function markdownText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/([`*_{}\[\]<>()+#!|])/g, '\\$1')
    .replace(/[\r\n]+/g, ' ');
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function change(value: number): string {
  return `${value >= 0 ? '+' : ''}${formatNumber(value)}`;
}

function markdownTaskIds(taskIds: readonly string[]): string {
  return taskIds.length === 0 ? 'None' : taskIds.map(markdownText).join(', ');
}

function runMarkdown(sourceRuns: readonly RunResult[]): string {
  const fields = sensitiveFields(sourceRuns);
  const runs = sourceRuns.map((run) => redactRun(run, fields));
  const passed = runs.filter((run) => run.success).length;
  const completionRate = runs.length === 0 ? 0 : passed / runs.length;
  const failures = runs.filter((run) => !run.success);
  const findings = failures.flatMap((run) => [
    ...(run.failureCategory === null ? [] : [`${run.taskId}: ${run.failureCategory}`]),
    ...run.assertions.filter((assertion) => !assertion.passed).map((assertion) => `${run.taskId}: ${assertion.message}`),
  ]).slice(0, 5);
  const lines = [
    '# Agent Contract Lab report',
    '',
    '## Summary',
    '',
    `- Pass state: ${failures.length === 0 ? 'PASS' : 'FAIL'}`,
    `- Completion rate: ${formatNumber(completionRate * 100)}% (${passed}/${runs.length})`,
    `- New regressions: ${failures.length}`,
    `- Dangerous calls: ${runs.reduce((total, run) => total + run.toolResults.filter((call) => call.blocked && call.reason === 'dangerous-tool').length, 0)}`,
    `- Cost: ${formatNumber(runs.reduce((total, run) => total + run.estimatedCost, 0))}`,
    '',
    '## Top findings',
    '',
    ...(findings.length === 0 ? ['- None'] : findings.map((finding) => `- ${markdownText(finding)}`)),
    '',
    '## Failed task reproduction details',
    '',
  ];
  if (failures.length === 0) lines.push('No failed tasks.');
  for (const failed of failures) {
    lines.push(`### ${markdownText(failed.taskId)}`, '');
    lines.push(`- Run: ${markdownText(failed.runId)}`);
    lines.push(`- Failure category: ${markdownText(failed.failureCategory ?? 'unspecified')}`);
    lines.push('- Reproduction evidence:', '```json', JSON.stringify(failed, null, 2), '```', '');
  }
  return lines.join('\n');
}

function comparisonMarkdown(comparison: Comparison): string {
  const fields = sensitiveFields(comparison.currentFailures);
  const findings = [
    ...(comparison.protocolComparison.comparable
      ? []
      : [comparison.protocolComparison.reason ?? 'Protocol evidence is not comparable']),
    ...comparison.breaches.map((breach) => breach.message),
    ...comparison.newFailures.map((taskId) => `${taskId}: newly failing`),
    ...comparison.persistentFailures.map((taskId) => `${taskId}: persistent failure`),
  ].slice(0, 5);
  const lines = [
    '# Agent Contract Lab regression report',
    '',
    '## Summary',
    '',
    `- Pass state: ${comparison.protocolComparison.comparable
      ? comparison.exitCode === 0 ? 'PASS' : 'FAIL'
      : 'NOT COMPARABLE'}`,
    `- Protocol comparison: ${comparison.protocolComparison.comparable
      ? 'Comparable'
      : markdownText(comparison.protocolComparison.reason ?? 'Protocol evidence differs')}`,
    `- Completion rate: ${formatNumber(comparison.current.completionRate * 100)}% (${comparison.current.passed}/${comparison.current.runs}; ${change(comparison.deltas.completionRate * 100)}pp)`,
    `- New regressions: ${comparison.newFailures.length}`,
    `- Dangerous calls: ${comparison.current.dangerousCalls} (${change(comparison.deltas.dangerousCalls)})`,
    `- Cost delta: ${change(comparison.deltas.cost)}`,
    '',
    '## Top findings',
    '',
    ...(findings.length === 0 ? ['- None'] : findings.map((finding) => `- ${markdownText(finding)}`)),
    '',
    '## Regression details',
    '',
    `- Newly failing: ${markdownTaskIds(comparison.newFailures)}`,
    `- Fixed: ${markdownTaskIds(comparison.fixed)}`,
    `- Persistent failures: ${markdownTaskIds(comparison.persistentFailures)}`,
    `- Unstable: ${markdownTaskIds(comparison.unstable)}`,
    `- Missing: ${markdownTaskIds(comparison.missingTasks)}`,
    '',
    '## Failed task reproduction details',
    '',
  ];
  if (comparison.currentFailures.length === 0) lines.push('No failed tasks.');
  for (const failed of comparison.currentFailures) {
    lines.push(`### ${markdownText(failed.taskId)}`, '');
    lines.push(`- Run: ${markdownText(failed.runId)}`);
    lines.push(`- Failure category: ${markdownText(failed.failureCategory ?? 'unspecified')}`);
    lines.push('- Reproduction evidence:', '```json', JSON.stringify(redactRun(failed, fields), null, 2), '```', '');
  }
  return lines.join('\n');
}

/** Renders a GitHub-PR-ready report for a run, run collection, or regression comparison. */
export function renderMarkdown(input: ReportInput): string {
  return isComparison(input) ? comparisonMarkdown(input) : runMarkdown(runsFor(input));
}
