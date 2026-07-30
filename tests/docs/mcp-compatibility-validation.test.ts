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

test('prescribes the read-only probe that emits Tasks capability evidence', async () => {
  const record = await readFile('MCP_COMPATIBILITY_VALIDATION.md', 'utf8');

  expect(record).toContain('acl probe <operator-supplied-server-config.json>');
  expect(record).not.toContain('acl inspect <operator-supplied-server-config.json> --format json');
  expect(record).toContain('negotiated protocol version');
  expect(record).toContain('protocol connection mode');
  expect(record).toContain('`io.modelcontextprotocol/tasks` advertisement');
});
