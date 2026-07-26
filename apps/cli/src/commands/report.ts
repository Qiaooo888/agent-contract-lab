import { renderJson, renderMarkdown } from '@acl/report';
import { loadReportInput } from '../io.js';

export type ReportFormat = 'json' | 'markdown';

export async function runReport(path: string, format: ReportFormat): Promise<number> {
  const input = await loadReportInput(path);
  const output = format === 'json' ? renderJson(input) : renderMarkdown(input);
  process.stdout.write(`${output}\n`);
  return 0;
}
