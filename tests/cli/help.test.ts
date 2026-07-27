import { describe, expect, test } from 'vitest';
import { runCli } from './helpers.js';

describe('acl help', () => {
  test('shows help when invoked without a command', async () => {
    const result = await runCli([]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Usage: acl');
    expect(result.stdout).toContain('Commands:');
  });

  test('lists all seven commands, exit codes, and both local fixture examples', async () => {
    const result = await runCli(['--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('inspect <server-config>');
    expect(result.stdout).toContain('test [options] [server-config]');
    expect(result.stdout).toContain('init <server-config>');
    expect(result.stdout).toContain('baseline <run-result>');
    expect(result.stdout).toContain('compare <baseline> <current>');
    expect(result.stdout).toContain('report <run-result>');
    expect(result.stdout).toContain('bench');
    expect(result.stdout).not.toContain('catalog>\\n');
    expect(result.stdout).toContain('fixtures/adversarial-server/stdio.json');
    expect(result.stdout).toContain('fixtures/good-server/stdio.json');
    expect(result.stdout).toContain('Exit codes: 0 success, 1 threshold breach, 2 invalid input, 3 runtime failure');
  });

  test.each(['init', 'inspect', 'test', 'baseline', 'compare', 'report', 'bench'])(
    '%s provides focused command help',
    async (command) => {
      const result = await runCli([command, '--help']);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.stdout).toContain(`Usage: acl ${command}`);
      expect(result.stdout).toContain('Examples:');
    },
  );

  test('unknown commands use the invalid-arguments exit code', async () => {
    const result = await runCli(['unknown']);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("unknown command 'unknown'");
  });
});
