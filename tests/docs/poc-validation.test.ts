import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

test('records the exact frozen PoC compatibility and benchmark limits', async () => {
  const record = await readFile('POC_VALIDATION.md', 'utf8');

  expect(record).toContain('MCP `2025-11-25`');
  expect(record).toContain('`@modelcontextprotocol/sdk` `1.29.0`');
  expect(record).toContain('30 tasks');
  expect(record).toContain('deterministic');
  expect(record).toContain('not evidence of real-model quality');
});
