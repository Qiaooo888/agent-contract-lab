import { execFile } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';

const execFileAsync = promisify(execFile);
const repositoryRoot = process.cwd();
const runner = join(repositoryRoot, '.github/actions/agent-contract-lab/run.mjs');
let root: string;
let actionPath: string;
let cliPath: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'acl-action-e2e-'));
  const actionRoot = join(root, 'action-source');
  actionPath = join(actionRoot, '.github/actions/agent-contract-lab');
  cliPath = join(actionRoot, 'apps/cli/dist/index.js');
  await mkdir(actionPath, { recursive: true });
  await mkdir(join(actionRoot, 'apps/cli/dist'), { recursive: true });
  const require = createRequire(join(repositoryRoot, 'apps/cli/package.json'));
  const { build } = require('esbuild') as {
    build(options: Record<string, unknown>): Promise<void>;
  };
  await build({
    entryPoints: [join(repositoryRoot, 'apps/cli/src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
    outfile: cliPath,
  });
}, 30_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

test('built CLI Action artifacts and summary redact a configured secret echoed as a tool name', async () => {
  const workspace = join(root, 'caller-workspace');
  await mkdir(workspace);
  const secret = 'e2e_secret_tool_name_must_not_leak';
  await writeFile(join(workspace, 'server.json'), `${JSON.stringify({
    transport: 'stdio',
    command: process.execPath,
    args: [
      join(repositoryRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
      'inspect-tool-name-echo-argv',
      '--token',
      secret,
    ],
  })}\n`, 'utf8');
  const output = join(root, 'github-output.txt');
  const summary = join(root, 'github-summary.md');
  await writeFile(output, '', 'utf8');
  await writeFile(summary, '', 'utf8');

  const result = await execFileAsync(process.execPath, [runner], {
    env: {
      ...process.env,
      ACTION_PATH: actionPath,
      CALLER_WORKSPACE: workspace,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      INPUT_MODE: 'inspect',
      INPUT_CONFIG: 'server.json',
      INPUT_SUITE: '',
      INPUT_BASELINE: '',
      INPUT_CURRENT: '',
      INPUT_SAFETY_MODE: 'dry-run',
      INPUT_STATIC_ONLY: 'true',
      INPUT_FAIL_ON: 'none',
      NO_COLOR: '1',
    },
    timeout: 30_000,
    windowsHide: true,
  });

  expect(result.stderr).toBe('');
  const outputSource = await readFile(output, 'utf8');
  const artifactPath = /^artifact-path=(.+)$/m.exec(outputSource)?.[1];
  expect(artifactPath).toBeTruthy();
  const artifact = await readFile(artifactPath!, 'utf8');
  const summarySource = await readFile(summary, 'utf8');
  expect(artifact).not.toContain(secret);
  expect(summarySource).not.toContain(secret);
  expect(artifact).toContain('"tool": "[REDACTED]"');
  expect(summarySource).toContain('REDACTED');
});
