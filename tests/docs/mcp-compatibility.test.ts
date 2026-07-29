import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

test('documents the frozen PoC separately from the local dual-compatibility validation', async () => {
  const [dependencies, readme, validation] = await Promise.all([
    readFile('DEPENDENCIES.md', 'utf8'),
    readFile('README.md', 'utf8'),
    readFile('POC_VALIDATION.md', 'utf8'),
  ]);

  expect(dependencies).toContain('`@modelcontextprotocol/client` `2.0.0-beta.5`');
  expect(dependencies).toContain('`2026-07-28`');
  expect(dependencies).toContain('not comparable');
  expect(readme).toContain('fixture evidence only');
  expect(validation).toContain('`v0.1.0-poc`');
  expect(validation).toContain('must not be read back');
});
