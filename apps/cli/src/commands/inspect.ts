import { inspectContract } from '@acl/contract-inspector';
import { redactSensitiveData, type Finding, type JsonValue } from '@acl/core';
import { discoverTools } from '@acl/protocol-adapters';
import { loadServerConfig } from '../io.js';
import { ensureSafeArtifactPath, writeArtifactFile } from '../artifacts.js';

export type InspectFormat = 'json' | 'markdown';
export type FindingSeverity = Finding['severity'];
export type FailOnSeverity = FindingSeverity | 'none';

export interface InspectOptions {
  format?: InspectFormat;
  minSeverity?: FindingSeverity;
  failOn?: FailOnSeverity;
  jsonOutput?: string;
}

function redactFinding(finding: Finding, secrets: readonly string[]): Finding {
  const redacted = redactSensitiveData(
    finding as unknown as JsonValue,
    { sensitiveValues: secrets },
  ) as unknown as Finding;
  return {
    ...redacted,
    ruleId: finding.ruleId,
    severity: finding.severity,
    confidence: finding.confidence,
  };
}

const severityRank: Record<FindingSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
};

function markdownText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/([\\`*_{}\[\]<>()+#!|])/g, '\\$1');
}

function renderFindingsMarkdown(findings: readonly Finding[]): string {
  const lines = ['# Agent Contract Lab inspection', '', `Findings: ${findings.length}`, ''];
  if (findings.length === 0) lines.push('No findings.');
  for (const finding of findings) {
    lines.push(
      `## ${markdownText(finding.ruleId)} — ${markdownText(finding.tool)}`,
      '',
      `- **Severity:** ${finding.severity}`,
      `- **Confidence:** ${finding.confidence}`,
      `- **Explanation:** ${markdownText(finding.explanation)}`,
      `- **Suggested fix:** ${markdownText(finding.suggestedFix)}`,
      '- **Evidence:**',
      '```json',
      JSON.stringify(finding.evidence, null, 2),
      '```',
      '',
    );
  }
  return lines.join('\n');
}

export async function runInspect(configPath: string, options: InspectOptions = {}): Promise<0 | 1> {
  const format = options.format ?? 'json';
  const minSeverity = options.minSeverity ?? 'info';
  const failOn = options.failOn ?? 'none';
  if (options.jsonOutput !== undefined) {
    await ensureSafeArtifactPath(options.jsonOutput, 'Inspection JSON artifact');
  }
  const loaded = await loadServerConfig(configPath);
  const discovery = await discoverTools(loaded.config);
  let allFindings: Finding[];
  try {
    allFindings = inspectContract(discovery.tools);
  } finally {
    await discovery.close();
  }
  const findings = allFindings
    .filter((finding) => severityRank[finding.severity] >= severityRank[minSeverity])
    .map((finding) => redactFinding(finding, loaded.secrets));
  const output = format === 'json'
    ? JSON.stringify(findings, null, 2)
    : renderFindingsMarkdown(findings);
  if (options.jsonOutput !== undefined) {
    await writeArtifactFile(options.jsonOutput, `${JSON.stringify(findings, null, 2)}\n`, {
      overwrite: false,
      label: 'Inspection JSON artifact',
    });
  }
  process.stdout.write(`${output}\n`);
  return failOn !== 'none'
    && allFindings.some((finding) => severityRank[finding.severity] >= severityRank[failOn])
    ? 1
    : 0;
}
