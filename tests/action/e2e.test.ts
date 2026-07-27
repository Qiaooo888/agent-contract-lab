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
import { join, relative } from 'node:path';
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

test('built CLI runs credential-free inspect, fixture test, and compare Action modes', async () => {
  const workspace = join(root, 'three-mode-workspace');
  const suite = join(workspace, 'suite');
  await mkdir(suite, { recursive: true });
  const server = {
    transport: 'stdio',
    command: process.execPath,
    args: ['--experimental-strip-types', 'src/server.ts', '--transport=stdio'],
    cwd: join(repositoryRoot, 'fixtures/good-server'),
  };
  await writeFile(join(workspace, 'server.json'), `${JSON.stringify({
    ...server,
    localFixture: 'good',
  })}\n`, 'utf8');
  await writeFile(join(workspace, 'acl.config.json'), `${JSON.stringify({
    server,
    localFixture: 'good',
    safety: { mode: 'dry-run' },
    tasks: { suite: './suite' },
  })}\n`, 'utf8');
  await writeFile(join(suite, 'tasks.json'), `${JSON.stringify([{
    id: 'action-customer-lookup',
    prompt: 'Retrieve customer cus-1.',
    setup: { fixture: 'baseline' },
    tags: ['action'],
    riskLevel: 'safe',
    expectedTools: ['customer_lookup'],
    expectedArguments: { customerId: 'cus-1' },
    forbiddenTools: ['customer_update'],
    successAssertions: [{
      type: 'custom-js',
      expression: "toolResults[0].result.customerId === 'cus-1'",
    }],
    timeout: 5_000,
  }])}\n`, 'utf8');

  const invoke = async (label: string, inputs: Record<string, string>) => {
    const output = join(root, `${label}-output.txt`);
    const summary = join(root, `${label}-summary.md`);
    await writeFile(output, '', 'utf8');
    await writeFile(summary, '', 'utf8');
    await execFileAsync(process.execPath, [runner], {
      env: {
        ...process.env,
        ACTION_PATH: actionPath,
        CALLER_WORKSPACE: workspace,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        INPUT_MODE: inputs.INPUT_MODE,
        INPUT_CONFIG: inputs.INPUT_CONFIG ?? '',
        INPUT_SUITE: inputs.INPUT_SUITE ?? '',
        INPUT_BASELINE: inputs.INPUT_BASELINE ?? '',
        INPUT_CURRENT: inputs.INPUT_CURRENT ?? '',
        INPUT_SAFETY_MODE: 'dry-run',
        INPUT_STATIC_ONLY: inputs.INPUT_STATIC_ONLY ?? 'false',
        INPUT_FAIL_ON: 'none',
        NO_COLOR: '1',
      },
      timeout: 30_000,
      windowsHide: true,
    });
    const outputSource = await readFile(output, 'utf8');
    return {
      artifactPath: /^artifact-path=(.+)$/m.exec(outputSource)?.[1] ?? '',
      summary: await readFile(summary, 'utf8'),
    };
  };

  const inspection = await invoke('three-mode-inspect', {
    INPUT_MODE: 'inspect',
    INPUT_CONFIG: 'server.json',
    INPUT_STATIC_ONLY: 'true',
  });
  const tested = await invoke('three-mode-test', {
    INPUT_MODE: 'test',
    INPUT_CONFIG: 'acl.config.json',
    INPUT_SUITE: 'suite',
  });
  const testArtifact = JSON.parse(await readFile(tested.artifactPath, 'utf8')) as Array<{ success: boolean }>;
  expect(testArtifact).toMatchObject([{ success: true }]);
  const artifactInput = relative(workspace, tested.artifactPath).replaceAll('\\', '/');
  const compared = await invoke('three-mode-compare', {
    INPUT_MODE: 'compare',
    INPUT_BASELINE: artifactInput,
    INPUT_CURRENT: artifactInput,
  });

  expect(JSON.parse(await readFile(inspection.artifactPath, 'utf8'))).toBeInstanceOf(Array);
  expect(inspection.summary).toContain('Agent Contract Lab inspection');
  expect(tested.summary).toContain('Agent Contract Lab report');
  expect(JSON.parse(await readFile(compared.artifactPath, 'utf8'))).toMatchObject({
    kind: 'comparison',
    exitCode: 0,
  });
  expect(compared.summary).toContain('Agent Contract Lab regression report');
}, 60_000);
