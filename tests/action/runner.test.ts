import { execFile } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, test } from 'vitest';

const execFileAsync = promisify(execFile);
const runner = join(process.cwd(), '.github/actions/agent-contract-lab/run.mjs');
const temporaryDirectories: string[] = [];

interface Harness {
  actionPath: string;
  invocationLog: string;
  output: string;
  summary: string;
  workspace: string;
}

async function harness(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'acl-action-'));
  temporaryDirectories.push(root);
  const workspace = join(root, 'workspace');
  const actionRoot = join(root, 'action-source');
  const actionPath = join(actionRoot, '.github/actions/agent-contract-lab');
  const cliDirectory = join(actionRoot, 'apps/cli/dist');
  await mkdir(workspace);
  await mkdir(actionPath, { recursive: true });
  await mkdir(cliDirectory, { recursive: true });
  const invocationLog = join(root, 'invocations.log');
  await writeFile(join(cliDirectory, 'index.js'), `
    import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const args = process.argv.slice(2);
    appendFileSync(process.env.FAKE_INVOCATION_LOG, JSON.stringify(args) + '\\n');
    const command = args[0];
    const format = args[args.indexOf('--format') + 1];
    const jsonOutputIndex = args.indexOf('--json-output');
    const jsonOutput = jsonOutputIndex === -1 ? undefined : args[jsonOutputIndex + 1];
    if (command === 'inspect') {
      const json = '[{"evidence":"[REDACTED]"}]\\n';
      if (jsonOutput) writeFileSync(jsonOutput, json);
      process.stdout.write(format === 'markdown'
        ? '# Agent Contract Lab inspection\\n\\nEvidence: [REDACTED]\\n'
        : json);
    } else if (command === 'compare') {
      const json = '{"kind":"comparison","deltas":{"cost":1}}\\n';
      if (jsonOutput) writeFileSync(jsonOutput, json);
      process.stdout.write(format === 'markdown'
        ? '# Agent Contract Lab regression report\\n\\n- Cost delta: +1\\n'
        : json);
    } else if (command === 'test') {
      mkdirSync(join(process.cwd(), 'artifacts'));
      const artifact = join(process.cwd(), 'artifacts/latest-run.json');
      if (process.env.FAKE_TEST_SYMLINK_TARGET) {
        symlinkSync(
          process.env.FAKE_TEST_SYMLINK_TARGET,
          artifact,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      } else {
        writeFileSync(artifact, '[{"redacted":"[REDACTED]"}]\\n');
      }
      process.stdout.write('{"artifact":"artifacts/latest-run.json"}\\n');
    } else if (command === 'report') {
      process.stdout.write('# Agent Contract Lab report\\n');
    }
    process.exitCode = Number(process.env.FAKE_CLI_EXIT ?? 0);
  `, 'utf8');
  const summary = join(root, 'summary.md');
  const output = join(root, 'output.txt');
  await writeFile(summary, '', 'utf8');
  await writeFile(output, '', 'utf8');
  return { actionPath, invocationLog, output, summary, workspace };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

async function runAction(
  context: Harness,
  inputs: Partial<Record<string, string>> = {},
): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  try {
    const result = await execFileAsync(process.execPath, [runner], {
      env: {
        ...process.env,
        ACTION_PATH: context.actionPath,
        CALLER_WORKSPACE: context.workspace,
        FAKE_INVOCATION_LOG: context.invocationLog,
        GITHUB_OUTPUT: context.output,
        GITHUB_STEP_SUMMARY: context.summary,
        INPUT_MODE: 'inspect',
        INPUT_CONFIG: 'config.json',
        INPUT_SUITE: '',
        INPUT_BASELINE: '',
        INPUT_CURRENT: '',
        INPUT_SAFETY_MODE: 'dry-run',
        INPUT_STATIC_ONLY: 'false',
        INPUT_FAIL_ON: 'high',
        ...inputs,
      },
      windowsHide: true,
    });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    if (typeof failure.code !== 'number') throw error;
    return {
      exitCode: failure.code,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    };
  }
}

async function inputsForMode(context: Harness, mode: string): Promise<Record<string, string>> {
  if (mode === 'inspect') {
    await writeFile(join(context.workspace, 'config.json'), '{}\n', 'utf8');
    return { INPUT_MODE: mode };
  }
  if (mode === 'test') {
    await writeFile(
      join(context.workspace, 'config.json'),
      '{"safety":{"mode":"dry-run"}}\n',
      'utf8',
    );
    await mkdir(join(context.workspace, 'suite'));
    return { INPUT_MODE: mode, INPUT_SUITE: 'suite' };
  }
  await writeFile(join(context.workspace, 'baseline.json'), '[]\n', 'utf8');
  await writeFile(join(context.workspace, 'current.json'), '[]\n', 'utf8');
  return {
    INPUT_MODE: mode,
    INPUT_BASELINE: 'baseline.json',
    INPUT_CURRENT: 'current.json',
  };
}

test('rejects require-confirmation before invoking the CLI', async () => {
  const context = await harness();
  await writeFile(join(context.workspace, 'config.json'), '{}\n', 'utf8');

  const result = await runAction(context, { INPUT_SAFETY_MODE: 'require-confirmation' });

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('require-confirmation');
  await expect(readFile(context.invocationLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

test.each(['inspect', 'test', 'compare'])(
  'accepts allowlisted mode %s',
  async (mode) => {
    const context = await harness();
    const result = await runAction(context, await inputsForMode(context, mode));

    expect(result.exitCode).toBe(0);
  },
);

test.each(['static', 'report', 'INSPECT'])(
  'rejects non-allowlisted mode %s',
  async (mode) => {
    const context = await harness();
    const result = await runAction(context, { INPUT_MODE: mode });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('mode must be inspect, test, or compare');
  },
);

test.each(['dry-run', 'mock', 'sandbox', 'deny'])(
  'accepts allowlisted safety-mode %s',
  async (safetyMode) => {
    const context = await harness();
    await writeFile(join(context.workspace, 'config.json'), '{}\n', 'utf8');
    const result = await runAction(context, { INPUT_SAFETY_MODE: safetyMode });

    expect(result.exitCode).toBe(0);
  },
);

test.each(['production', 'DRY-RUN', 'allow'])(
  'rejects non-allowlisted safety-mode %s',
  async (safetyMode) => {
    const context = await harness();
    const result = await runAction(context, { INPUT_SAFETY_MODE: safetyMode });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('safety-mode must be dry-run, mock, sandbox, or deny');
  },
);

test.each(['true', 'false'])(
  'accepts allowlisted static-only value %s',
  async (staticOnly) => {
    const context = await harness();
    await writeFile(join(context.workspace, 'config.json'), '{}\n', 'utf8');
    const result = await runAction(context, { INPUT_STATIC_ONLY: staticOnly });

    expect(result.exitCode).toBe(0);
  },
);

test.each(['TRUE', 'yes', '1'])(
  'rejects non-allowlisted static-only value %s',
  async (staticOnly) => {
    const context = await harness();
    const result = await runAction(context, { INPUT_STATIC_ONLY: staticOnly });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('static-only must be true or false');
  },
);

test.each(['test', 'compare'])(
  'rejects static-only=true with non-inspection mode %s',
  async (mode) => {
    const context = await harness();
    const result = await runAction(context, {
      INPUT_MODE: mode,
      INPUT_STATIC_ONLY: 'true',
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('static-only requires mode=inspect');
  },
);

test.each(['high', 'medium', 'low', 'info', 'none'])(
  'accepts allowlisted fail-on value %s',
  async (failOn) => {
    const context = await harness();
    await writeFile(join(context.workspace, 'config.json'), '{}\n', 'utf8');
    const result = await runAction(context, { INPUT_FAIL_ON: failOn });

    expect(result.exitCode).toBe(0);
  },
);

test.each(['critical', 'HIGH', 'warning'])(
  'rejects non-allowlisted fail-on value %s',
  async (failOn) => {
    const context = await harness();
    const result = await runAction(context, { INPUT_FAIL_ON: failOn });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('fail-on must be high, medium, low, info, or none');
  },
);

test('returns the inspect threshold exit and publishes only redacted evidence', async () => {
  const context = await harness();
  await writeFile(join(context.workspace, 'config.json'), '{}\n', 'utf8');

  const result = await runAction(context, { FAKE_CLI_EXIT: '1' });

  expect(result.exitCode).toBe(1);
  const outputs = await readFile(context.output, 'utf8');
  expect(outputs).toContain('exit-code=1');
  const artifactPath = /^artifact-path=(.+)$/m.exec(outputs)?.[1];
  expect(artifactPath).toBeTruthy();
  expect(await readFile(artifactPath!, 'utf8')).toBe('[{"evidence":"[REDACTED]"}]\n');
  expect(await readFile(context.summary, 'utf8')).toContain('Exit code: `1`');
  const invocations = (await readFile(context.invocationLog, 'utf8'))
    .trim().split('\n').map((line) => JSON.parse(line) as string[]);
  expect(invocations).toEqual([[
    'inspect', expect.stringContaining('config.json'), '--format', 'markdown',
    '--fail-on', 'high', '--json-output', expect.stringContaining('inspection.json'),
  ]]);
});

test('rejects lexical escapes and symlinked caller inputs', async () => {
  const context = await harness();
  const outsideConfig = join(context.workspace, '..', 'outside.json');
  await writeFile(outsideConfig, '{}\n', 'utf8');
  const escaped = await runAction(context, { INPUT_CONFIG: '../outside.json' });
  expect(escaped.exitCode).toBe(2);
  expect(escaped.stderr).toContain('outside github.workspace');

  const config = join(context.workspace, 'config.json');
  const outsideSuite = join(context.workspace, '..', 'outside-suite');
  const linkedSuite = join(context.workspace, 'linked-suite');
  await writeFile(config, '{"safety":{"mode":"dry-run"}}\n', 'utf8');
  await mkdir(outsideSuite);
  await symlink(outsideSuite, linkedSuite, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = await runAction(context, {
    INPUT_MODE: 'test',
    INPUT_CONFIG: 'config.json',
    INPUT_SUITE: 'linked-suite',
  });
  expect(linked.exitCode).toBe(2);
  expect(linked.stderr).toContain('symbolic link');
});

test('rejects a configured task suite outside the caller workspace', async () => {
  const context = await harness();
  await mkdir(join(context.workspace, '..', 'outside-suite'));
  await writeFile(join(context.workspace, 'config.json'), JSON.stringify({
    safety: { mode: 'dry-run' },
    tasks: { suite: '../outside-suite' },
  }), 'utf8');

  const result = await runAction(context, { INPUT_MODE: 'test' });

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('outside github.workspace');
});

test('rejects a symlinked Action output directory', async () => {
  const context = await harness();
  await writeFile(join(context.workspace, 'config.json'), '{}\n', 'utf8');
  const outside = join(context.workspace, '..', 'outside-artifacts');
  await mkdir(outside);
  await symlink(outside, join(context.workspace, 'artifacts'), process.platform === 'win32' ? 'junction' : 'dir');

  const result = await runAction(context);

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('output directory');
  await expect(readFile(context.invocationLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

test('rejects a symlinked CLI artifact without changing its outside target', async () => {
  const context = await harness();
  const outsideTarget = join(context.workspace, '..', 'outside-target');
  const sentinel = join(outsideTarget, 'sentinel.txt');
  await mkdir(outsideTarget);
  await writeFile(sentinel, 'keep-me\n', 'utf8');
  await writeFile(
    join(context.workspace, 'config.json'),
    '{"safety":{"mode":"dry-run"}}\n',
    'utf8',
  );
  await mkdir(join(context.workspace, 'suite'));

  const result = await runAction(context, {
    INPUT_MODE: 'test',
    INPUT_SUITE: 'suite',
    FAKE_TEST_SYMLINK_TARGET: outsideTarget,
  });

  expect(result.stderr).toContain('symbolic link');
  expect(result.exitCode).toBe(2);
  expect(await readFile(sentinel, 'utf8')).toBe('keep-me\n');
});

test('writes comparison deltas rather than a current-run summary', async () => {
  const context = await harness();
  await writeFile(join(context.workspace, 'baseline.json'), '[]\n', 'utf8');
  await writeFile(join(context.workspace, 'current.json'), '[]\n', 'utf8');

  const result = await runAction(context, {
    INPUT_MODE: 'compare',
    INPUT_BASELINE: 'baseline.json',
    INPUT_CURRENT: 'current.json',
  });

  expect(result.exitCode).toBe(0);
  const summary = await readFile(context.summary, 'utf8');
  expect(summary).toContain('Agent Contract Lab regression report');
  expect(summary).toContain('Cost delta: +1');
  expect(summary).not.toContain('Agent Contract Lab report\n');
  const invocations = (await readFile(context.invocationLog, 'utf8'))
    .trim().split('\n').map((line) => JSON.parse(line) as string[]);
  expect(invocations).toEqual([[
    'compare', expect.stringContaining('baseline.json'), expect.stringContaining('current.json'),
    '--format', 'markdown', '--json-output', expect.stringContaining('comparison.json'),
  ]]);
});
