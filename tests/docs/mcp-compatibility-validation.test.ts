import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

test('records local MCP compatibility evidence and its non-equivalence boundary', async () => {
  const record = await readFile('MCP_COMPATIBILITY_VALIDATION.md', 'utf8');

  expect(record).toContain('modern-discovery');
  expect(record).toContain('legacy-fallback');
  expect(record).toContain('not comparable');
  expect(record).toContain('protocol-equivalence evidence');
  expect(record).toContain('No public or production MCP server');
});
