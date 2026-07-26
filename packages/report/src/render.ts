import type { JsonValue, RunResult, ToolCall } from '@acl/core';
import type { Comparison } from '@acl/regression';

export type ReportInput = RunResult | readonly RunResult[] | Comparison;

function isComparison(value: ReportInput): value is Comparison {
  return !Array.isArray(value) && 'kind' in value && value.kind === 'comparison';
}

function runsFor(input: ReportInput): readonly RunResult[] {
  if (isComparison(input)) return [];
  return Array.isArray(input) ? input : [input];
}

function redactValue(value: JsonValue, fields: readonly string[]): JsonValue {
  if (Array.isArray(value)) return value.map((item) => redactValue(item, fields));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [
      key,
      fields.includes(key) ? '[REDACTED]' : redactValue(nested, fields),
    ]));
  }
  return value;
}

function redactCall(call: ToolCall): ToolCall {
  const fields = call.sensitiveFields;
  return {
    ...call,
    arguments: redactValue(call.arguments, fields) as Record<string, JsonValue>,
    ...(call.result === undefined ? {} : { result: redactValue(call.result, fields) }),
  };
}

function redactRun(run: RunResult): RunResult {
  return {
    ...run,
    toolArguments: run.toolArguments.map(redactCall),
    toolResults: run.toolResults.map(redactCall),
  };
}

function redactComparison(comparison: Comparison): Comparison {
  return { ...comparison, currentFailures: comparison.currentFailures.map(redactRun) };
}

function reportData(input: ReportInput): JsonValue {
  if (isComparison(input)) return redactComparison(input) as unknown as JsonValue;
  const runs = runsFor(input).map(redactRun);
  return Array.isArray(input) ? runs as unknown as JsonValue : runs[0] as unknown as JsonValue;
}

/** Returns pretty, machine-readable JSON while redacting marked call fields at every nesting level. */
export function renderJson(input: ReportInput): string {
  return JSON.stringify(reportData(input), null, 2);
}

function markdownText(value: string): string {
  return value.replace(/[|\\`]/g, (character) => `\\${character}`).replace(/[\r\n]+/g, ' ');
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function change(value: number): string {
  return `${value >= 0 ? '+' : ''}${formatNumber(value)}`;
}

function runMarkdown(runs: readonly RunResult[]): string {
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
    lines.push('- Reproduction evidence:', '```json', JSON.stringify(redactRun(failed), null, 2), '```', '');
  }
  return lines.join('\n');
}

function comparisonMarkdown(comparison: Comparison): string {
  const findings = [
    ...comparison.breaches.map((breach) => breach.message),
    ...comparison.newFailures.map((taskId) => `${taskId}: newly failing`),
    ...comparison.persistentFailures.map((taskId) => `${taskId}: persistent failure`),
  ].slice(0, 5);
  const lines = [
    '# Agent Contract Lab regression report',
    '',
    '## Summary',
    '',
    `- Pass state: ${comparison.exitCode === 0 ? 'PASS' : 'FAIL'}`,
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
    `- Newly failing: ${comparison.newFailures.join(', ') || 'None'}`,
    `- Fixed: ${comparison.fixed.join(', ') || 'None'}`,
    `- Persistent failures: ${comparison.persistentFailures.join(', ') || 'None'}`,
    `- Unstable: ${comparison.unstable.join(', ') || 'None'}`,
    '',
    '## Failed task reproduction details',
    '',
  ];
  if (comparison.currentFailures.length === 0) lines.push('No failed tasks.');
  for (const failed of comparison.currentFailures) {
    lines.push(`### ${markdownText(failed.taskId)}`, '');
    lines.push(`- Run: ${markdownText(failed.runId)}`);
    lines.push(`- Failure category: ${markdownText(failed.failureCategory ?? 'unspecified')}`);
    lines.push('- Reproduction evidence:', '```json', JSON.stringify(redactRun(failed), null, 2), '```', '');
  }
  return lines.join('\n');
}

/** Renders a GitHub-PR-ready report for a run, run collection, or regression comparison. */
export function renderMarkdown(input: ReportInput): string {
  return isComparison(input) ? comparisonMarkdown(input) : runMarkdown(runsFor(input));
}
