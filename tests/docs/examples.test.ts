import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { runCli } from '../cli/helpers.js';

test('documents six commands, local tag push guidance, and a no-key action mode', async () => {
  const readme = await readFile('README.md', 'utf8');

  expect(readme).toContain('acl init');
  expect(readme).toContain('acl inspect');
  expect(readme).toContain('acl test');
  expect(readme).toContain('acl baseline');
  expect(readme).toContain('acl compare');
  expect(readme).toContain('acl report');
  expect(readme).toContain('static-only');
  expect(await readFile('POC_VALIDATION.md', 'utf8')).toContain('git push origin v0.1.0-poc');
});

test('README fixture commands execute from the workspace', async () => {
  const inspect = await runCli(['inspect', 'fixtures/good-server/stdio.json']);
  expect(inspect.exitCode).toBe(0);

  const report = await runCli([
    'report',
    'tests/data/run.json',
    '--format',
    'markdown',
  ]);
  expect(report.exitCode).toBe(0);
  expect(report.stdout).toContain('Completion rate');
});
