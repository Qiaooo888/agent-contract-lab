import { expect, test } from 'vitest';
import { runCli } from '../cli/helpers.js';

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
