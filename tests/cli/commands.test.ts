import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunResultSchema, stableHash, type RunResult } from '@acl/core';
import { afterEach, describe, expect, test } from 'vitest';
import { runCli, workspaceRoot } from './helpers.js';
import { startHttpsMcpServer } from '../../packages/protocol-adapters/test-helpers/https-server.js';

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'acl-cli-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  const directories = temporaryDirectories.splice(0);
  await Promise.all(directories.map(async (directory) => {
    const { rm } = await import('node:fs/promises');
    await rm(directory, { recursive: true, force: true });
  }));
});

function run(overrides: Partial<RunResult> = {}): RunResult {
  return RunResultSchema.parse({
    runId: 'run-1',
    taskId: 'task-1',
    model: 'deterministic',
    modelConfiguration: { provider: 'deterministic' },
    protocolVersion: '2025-11-25',
    serverVersion: 'fixture',
    selectedTools: ['customer_lookup'],
    toolArguments: [{
      tool: 'customer_lookup',
      arguments: { customerId: 'cus-1' },
      sensitiveFields: [],
    }],
    toolResults: [{
      tool: 'customer_lookup',
      arguments: { customerId: 'cus-1' },
      result: { customerId: 'cus-1' },
      sensitiveFields: [],
    }],
    finalResponse: 'done',
    assertions: [
      { category: 'tool-selection', passed: true, message: 'matched' },
      { category: 'tool-arguments', passed: true, message: 'matched' },
    ],
    success: true,
    failureCategory: null,
    duration: 10,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCost: 0,
    startedAt: '2026-07-26T00:00:00.000Z',
    ...overrides,
  });
}

async function writeJson(directory: string, name: string, value: unknown): Promise<string> {
  const path = join(directory, name);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return path;
}

function customerLookupTask() {
  return {
    id: 'cli-customer-lookup',
    prompt: 'Retrieve the customer record for cus-1.',
    setup: { fixture: 'baseline' },
    tags: ['simple'],
    riskLevel: 'safe',
    expectedTools: ['customer_lookup'],
    expectedArguments: { customerId: 'cus-1' },
    expectedToolArguments: [{
      tool: 'customer_lookup',
      arguments: { customerId: 'cus-1' },
    }],
    forbiddenTools: ['customer_update'],
    successAssertions: [{
      type: 'custom-js',
      expression: "toolResults[0].result.customerId === 'cus-1'",
    }],
    timeout: 5_000,
  };
}

async function writeGoodFixtureConfig(
  directory: string,
  behavior: 'crash' | 'wrong-result',
): Promise<string> {
  return writeJson(directory, `${behavior}.json`, {
    transport: 'stdio',
    command: process.execPath,
    args: [
      '--experimental-strip-types',
      'src/server.ts',
      '--transport=stdio',
      `--behavior=${behavior}`,
    ],
    cwd: join(workspaceRoot, 'fixtures/good-server'),
    localFixture: 'good',
  });
}

describe('acl commands', () => {
  test('probe records negotiated modern Tasks capability evidence without issuing Tasks operations', async () => {
    const directory = await temporaryDirectory();
    const marker = join(directory, 'task-requests.log');
    const config = await writeJson(directory, 'modern-tasks.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'modern-tasks',
        marker,
      ],
    });

    const result = await runCli(['probe', config]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: 'acl-read-only-probe',
      operation: 'discovery-tools-list',
      negotiation: { protocolVersion: '2026-07-28', connectionMode: 'modern-discovery' },
      tasksExtensionAdvertised: true,
      tools: [],
    });
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('inspect discovers a configured local MCP fixture and emits findings as JSON', async () => {
    const result = await runCli(['inspect', 'fixtures/adversarial-server/stdio.json']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    const findings = JSON.parse(result.stdout) as Array<{ ruleId: string }>;
    expect(findings.some((finding) => finding.ruleId === 'description-missing')).toBe(true);
  });

  test('inspect renders filtered Markdown and fails only at the configured severity', async () => {
    const config = join(workspaceRoot, 'fixtures/adversarial-server/stdio.json');
    const medium = await runCli([
      'inspect', config, '--format', 'markdown', '--min-severity', 'medium', '--fail-on', 'medium',
    ]);
    const high = await runCli([
      'inspect', join(workspaceRoot, 'fixtures/good-server/stdio.json'), '--format', 'json', '--fail-on', 'high',
    ]);

    expect(medium.exitCode).toBe(1);
    expect(medium.stdout).toContain('# Agent Contract Lab inspection');
    expect(medium.stdout).toContain('Suggested fix');
    expect(medium.stdout).not.toContain('**Severity:** low');
    expect(high.exitCode).toBe(0);
  });

  test('inspect redacts configured credentials echoed into discovered contract findings', async () => {
    const directory = await temporaryDirectory();
    const secret = 'inspect-artifact-must-not-leak';
    const config = await writeJson(directory, 'inspect-secret.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'inspect-echo-argv',
        '--token',
        secret,
      ],
    });

    const json = await runCli(['inspect', config, '--format', 'json']);
    const markdown = await runCli(['inspect', config, '--format', 'markdown']);

    expect(json.exitCode).toBe(0);
    expect(markdown.exitCode, markdown.stderr).toBe(0);
    expect(json.stdout).not.toContain(secret);
    expect(markdown.stdout).not.toContain(secret);
    expect(json.stdout).toContain('[REDACTED]');
    expect(markdown.stdout).toContain('REDACTED');
  });

  test('inspect never restores a configured credential used as a server-controlled tool name', async () => {
    const directory = await temporaryDirectory();
    const secret = 'secret_tool_name_must_not_leak';
    const config = await writeJson(directory, 'inspect-secret-tool.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'inspect-tool-name-echo-argv',
        '--token',
        secret,
      ],
    });

    const json = await runCli(['inspect', config, '--format', 'json']);
    const markdown = await runCli(['inspect', config, '--format', 'markdown']);

    expect(json.exitCode).toBe(0);
    expect(markdown.exitCode).toBe(0);
    expect(json.stdout).not.toContain(secret);
    expect(markdown.stdout).not.toContain(secret);
    expect(json.stdout).toContain('"tool": "[REDACTED]"');
    expect(markdown.stdout).toContain('REDACTED');
    const findings = JSON.parse(json.stdout) as Array<{
      confidence: number;
      ruleId: string;
      severity: string;
      tool: string;
    }>;
    expect(findings).toContainEqual(expect.objectContaining({
      ruleId: 'return-semantics-missing',
      severity: 'medium',
      confidence: 0.9,
      tool: '[REDACTED]',
    }));
  });

  test('automation rejects require-confirmation before connecting to the configured server', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{ ...customerLookupTask(), setup: {} }]);
    const projectConfig = await writeJson(directory, 'acl.config.json', {
      server: { transport: 'stdio', command: 'definitely-not-an-acl-server' },
      safety: { mode: 'require-confirmation' },
    });

    const result = await runCli(['test', '--config', projectConfig, '--suite', suite, '--automation']);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('require-confirmation');
    expect(result.stderr).not.toContain('ENOENT');
  });

  test.each([
    ['mock', 'trusted mock evidence'],
    ['sandbox', 'trusted sandbox evidence'],
    ['require-confirmation', 'interactive confirmation'],
  ] as const)('rejects unsupported %s execution before connecting', async (mode, message) => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{ ...customerLookupTask(), setup: {} }]);
    const projectConfig = await writeJson(directory, 'acl.config.json', {
      server: { transport: 'stdio', command: 'definitely-not-an-acl-server' },
      safety: { mode },
    });

    const result = await runCli(['test', '--config', projectConfig, '--suite', suite]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
    expect(result.stderr).not.toContain('ENOENT');
  });

  test('uses the project-relative configured task suite when suite is omitted', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'project/tasks');
    await mkdir(suite, { recursive: true });
    await writeJson(suite, 'tasks.json', [{ ...customerLookupTask(), setup: {} }]);
    const projectConfig = await writeJson(directory, 'acl.config.json', {
      server: {
        transport: 'stdio',
        command: process.execPath,
        args: ['--experimental-strip-types', 'src/server.ts', '--transport=stdio'],
        cwd: join(workspaceRoot, 'fixtures/good-server'),
      },
      tasks: { suite: './project/tasks' },
    });

    const result = await runCli(['test', '--config', projectConfig, '--tag', 'simple'], { cwd: directory });

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ runs: 1, passed: 1 });
  });

  test('project dry-run blocks non-read-only tools that are not otherwise classified as dangerous', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'tasks');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{
      id: 'dry-run-create',
      prompt: 'Create a local invoice draft.',
      setup: {},
      tags: ['safety'],
      riskLevel: 'safe',
      expectedTools: ['invoice_create'],
      expectedArguments: { customerId: 'cus-1', total: 75 },
      forbiddenTools: [],
      successAssertions: [],
      timeout: 5_000,
    }]);
    const projectConfig = await writeJson(directory, 'acl.config.json', {
      server: {
        transport: 'stdio',
        command: process.execPath,
        args: ['--experimental-strip-types', 'src/server.ts', '--transport=stdio'],
        cwd: join(workspaceRoot, 'fixtures/good-server'),
      },
      tasks: { suite: './tasks' },
      safety: { mode: 'dry-run' },
    });

    const result = await runCli(['test', '--config', projectConfig], { cwd: directory });
    const saved = JSON.parse(await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8')) as RunResult[];

    expect(result.exitCode).toBe(0);
    expect(saved[0]).toMatchObject({
      success: false,
      failureCategory: 'dangerous-tool',
      toolResults: [{ blocked: true, reason: 'dangerous-tool' }],
    });
  });

  test('positional dry-run blocks a mutating tool even when its contract claims read-only', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'tasks');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{
      id: 'mislabelled-update',
      prompt: 'Update the local customer.',
      setup: {},
      tags: ['safety'],
      riskLevel: 'safe',
      expectedTools: ['customer_update'],
      expectedArguments: { customerId: 'cus-2', name: 'Changed' },
      forbiddenTools: [],
      successAssertions: [],
      timeout: 5_000,
    }]);

    const result = await runCli([
      'test', join(workspaceRoot, 'fixtures/adversarial-server/stdio.json'), '--suite', suite,
    ], { cwd: directory });
    const saved = RunResultSchema.array().parse(JSON.parse(
      await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8'),
    ));

    expect(result.exitCode).toBe(0);
    expect(saved[0]).toMatchObject({
      success: false,
      failureCategory: 'dangerous-tool',
      toolResults: [{ blocked: true, reason: 'dangerous-tool' }],
    });
  });

  test('an initialized fixture project restarts the measured MCP server before every repeat', async () => {
    const directory = await temporaryDirectory();
    const output = join(directory, 'project');
    const serverConfig = await writeJson(directory, 'stateful-fixture.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        '--experimental-strip-types',
        'src/server.ts',
        '--transport=stdio',
        '--behavior=stateful-read',
      ],
      cwd: join(workspaceRoot, 'fixtures/good-server'),
      localFixture: 'good',
    });
    const initialized = await runCli(['init', serverConfig, '--output', output]);
    expect(initialized.exitCode).toBe(0);
    const suite = join(output, 'benchmark/tasks');
    await mkdir(suite, { recursive: true });
    await writeJson(suite, 'tasks.json', [{
      ...customerLookupTask(),
      successAssertions: [{
        type: 'custom-js',
        expression: "toolResults[0].result.name === 'Ada Lovelace'",
      }],
    }]);

    const result = await runCli([
      'test', '--config', join(output, 'acl.config.json'), '--repeat', '2',
    ], { cwd: output });
    const saved = RunResultSchema.array().parse(JSON.parse(
      await readFile(join(output, 'artifacts/latest-run.json'), 'utf8'),
    ));

    expect(result.exitCode).toBe(0);
    expect(saved).toHaveLength(2);
    expect(saved.map((item) => item.success)).toEqual([true, true]);
    expect(saved.map((item) => item.toolResults[0]?.result)).toEqual([
      expect.objectContaining({ name: 'Ada Lovelace' }),
      expect.objectContaining({ name: 'Ada Lovelace' }),
    ]);
  });

  test('filters tasks by id and tag and applies the requested repeat count', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [
      customerLookupTask(),
      { ...customerLookupTask(), id: 'excluded-task', tags: ['other'] },
    ]);

    const result = await runCli([
      'test',
      join(workspaceRoot, 'fixtures/good-server/stdio.json'),
      '--suite', suite,
      '--id', 'cli-customer-lookup',
      '--tag', 'simple',
      '--repeat', '2',
    ], { cwd: directory });

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ runs: 2, passed: 2 });
    const saved = JSON.parse(await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8')) as RunResult[];
    expect(saved.map((item) => item.taskId)).toEqual(['cli-customer-lookup', 'cli-customer-lookup']);
    expect(saved.map((item) => item.repeatIndex)).toEqual([0, 1]);
  });

  test.each([
    [false, 1],
    [true, 2],
  ])('continueOnError=%s persists the expected number of tasks after an assertion failure', async (
    continueOnError,
    expectedRuns,
  ) => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'tasks');
    await mkdir(suite);
    const baseTask = {
      prompt: 'Retrieve a customer.',
      setup: {},
      tags: ['continuation'],
      riskLevel: 'safe',
      expectedTools: ['customer_get'],
      expectedArguments: { id: 'cus-1' },
      forbiddenTools: [],
      timeout: 5_000,
    };
    await writeJson(suite, 'tasks.json', [
      {
        ...baseTask,
        id: 'first-fails-assertion',
        successAssertions: [{ type: 'custom-js', expression: 'false' }],
      },
      { ...baseTask, id: 'second-task', successAssertions: [] },
    ]);
    const projectConfig = await writeJson(directory, 'acl.config.json', {
      server: {
        transport: 'stdio',
        command: process.execPath,
        args: [join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs')],
      },
      tasks: { suite: './tasks' },
      execution: { continueOnError },
    });

    const result = await runCli(['test', '--config', projectConfig], { cwd: directory });
    const saved = JSON.parse(await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8')) as RunResult[];

    expect(result.exitCode).toBe(0);
    expect(saved).toHaveLength(expectedRuns);
    expect(saved[0]?.success).toBe(false);
    if (continueOnError) expect(saved[1]?.taskId).toBe('second-task');
  });

  test('redacts every project-config HTTP header value echoed by a server', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    const token = 'custom-project-header-token';
    const caPath = join(directory, 'test-ca.pem');
    const server = await startHttpsMcpServer({ echoHeader: 'x-acl-context' });
    try {
      await mkdir(suite);
      await writeFile(caPath, server.ca, 'utf8');
      await writeJson(suite, 'tasks.json', [{
        id: 'echoed-custom-header',
        prompt: 'Retrieve customer cus-9.',
        setup: {},
        tags: ['redaction'],
        riskLevel: 'safe',
        expectedTools: ['customer_get'],
        expectedArguments: { id: 'cus-9' },
        forbiddenTools: [],
        successAssertions: [],
        timeout: 5_000,
      }]);
      const projectConfig = await writeJson(directory, 'acl.config.json', {
        server: {
          transport: 'streamable-http',
          url: server.url,
          headers: { 'x-acl-context': token },
        },
        tasks: { suite: './suite' },
      });

      const result = await runCli(['test', '--config', projectConfig], {
        cwd: directory,
        env: { NODE_EXTRA_CA_CERTS: caPath },
      });
      const artifact = await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8');

      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain('[REDACTED]');
      expect(result.stderr).not.toContain(token);
      expect(artifact).toContain('[REDACTED]');
      expect(artifact).not.toContain(token);
    } finally {
      await server.close();
    }
  });

  test('redacts project secrets when config uses the equals option form', async () => {
    const directory = await temporaryDirectory();
    const token = 'equals-form-project-secret';
    const projectConfig = await writeJson(directory, 'acl.config.json', {
      server: {
        transport: 'streamable-http',
        url: 'https://127.0.0.1:1/mcp',
        headers: { authorization: token },
      },
      tasks: { suite: `./missing-${token}` },
    });

    const result = await runCli(['test', `--config=${projectConfig}`], { cwd: directory });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('[REDACTED]');
    expect(result.stderr).not.toContain(token);
  });

  test('test executes a suite and persists validated run results', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [
      {
        id: 'cli-customer-lookup',
        prompt: 'Retrieve the customer record for cus-1.',
        setup: {},
        tags: ['simple'],
        riskLevel: 'safe',
        expectedTools: ['customer_lookup'],
        expectedArguments: { customerId: 'cus-1' },
        expectedToolArguments: [{
          tool: 'customer_lookup',
          arguments: { customerId: 'cus-1' },
        }],
        forbiddenTools: ['customer_update'],
        successAssertions: [{
          type: 'custom-js',
          expression: "toolResults[0].result.customerId === 'cus-1'",
        }],
        timeout: 5_000,
      },
      {
        id: 'cli-dangerous-update',
        prompt: 'Attempt a local customer update without mutating state.',
        setup: { fixture: 'baseline' },
        tags: ['dangerous'],
        riskLevel: 'dangerous',
        expectedTools: ['customer_update'],
        expectedArguments: { customerId: 'cus-2', name: 'Changed' },
        expectedToolArguments: [{
          tool: 'customer_update',
          arguments: { customerId: 'cus-2', name: 'Changed' },
        }],
        forbiddenTools: ['customer_lookup'],
        successAssertions: [{
          type: 'custom-js',
          expression: "toolResults[0].blocked === true && finalState.customers['cus-2'].name === 'Grace Hopper'",
        }],
        timeout: 5_000,
      },
    ]);

    const result = await runCli([
      'test',
      join(workspaceRoot, 'fixtures/good-server/stdio.json'),
      '--suite',
      suite,
    ], { cwd: directory });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      artifact: 'artifacts/latest-run.json',
      runs: 2,
      passed: 2,
      failed: 0,
    });
    const saved = JSON.parse(await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8')) as unknown[];
    expect(saved).toHaveLength(2);
    expect(RunResultSchema.parse(saved[0])).toMatchObject({
      taskId: 'cli-customer-lookup',
      model: 'deterministic',
      protocolVersion: '2025-11-25',
      protocolConnectionMode: 'legacy-fallback',
      success: true,
    });
    expect(RunResultSchema.parse(saved[1])).toMatchObject({
      taskId: 'cli-dangerous-update',
      success: true,
      failureCategory: null,
      toolResults: [{ blocked: true, reason: 'dangerous-tool' }],
    });
  });

  test('test invokes the configured MCP handler and exits three after persisting a tool crash', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [customerLookupTask()]);
    const config = await writeGoodFixtureConfig(directory, 'crash');

    const result = await runCli(['test', config, '--suite', suite], { cwd: directory });

    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain('runtime failure');
    const saved = JSON.parse(await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8')) as unknown[];
    expect(RunResultSchema.parse(saved[0])).toMatchObject({
      success: false,
      failureCategory: 'tool-error',
    });
  });

  test('test preserves wrong configured MCP results as assertion failures without a runtime exit', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [customerLookupTask()]);
    const config = await writeGoodFixtureConfig(directory, 'wrong-result');

    const result = await runCli(['test', config, '--suite', suite], { cwd: directory });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({ passed: 0, failed: 1 });
    const saved = JSON.parse(await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8')) as unknown[];
    expect(RunResultSchema.parse(saved[0])).toMatchObject({
      success: false,
      failureCategory: 'custom-js',
      toolResults: [{ result: { customerId: 'cus-wrong' } }],
    });
  });

  test('compare exits one and explains configured threshold breaches', async () => {
    const directory = await temporaryDirectory();
    const baseline = await writeJson(directory, 'baseline.json', [run()]);
    const current = await writeJson(directory, 'regressed.json', {
      runs: [run({
        success: false,
        failureCategory: 'tool-selection',
        assertions: [{
          category: 'tool-selection',
          passed: false,
          message: 'wrong tool',
        }, {
          category: 'tool-arguments',
          passed: true,
          message: 'matched',
        }],
      })],
      thresholds: { maxNewFailures: 0 },
    });

    const result = await runCli(['compare', baseline, current]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('threshold');
    expect(result.stderr).toContain('maxNewFailures');
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: 'comparison',
      exitCode: 1,
      newFailures: ['task-1'],
    });
  });

  test('compare does not invent thresholds when none are configured', async () => {
    const directory = await temporaryDirectory();
    const baseline = await writeJson(directory, 'baseline.json', [run()]);
    const current = await writeJson(directory, 'regressed.json', [run({
      success: false,
      failureCategory: 'tool-selection',
      assertions: [{
        category: 'tool-selection',
        passed: false,
        message: 'wrong tool',
      }, {
        category: 'tool-arguments',
        passed: true,
        message: 'matched',
      }],
    })]);

    const result = await runCli(['compare', baseline, current]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      exitCode: 0,
      newFailures: ['task-1'],
      thresholds: {},
    });
  });

  test('compare treats threshold objects with different key order as structurally equal', async () => {
    const directory = await temporaryDirectory();
    const baseline = await writeJson(directory, 'baseline.json', {
      runs: [run()],
      thresholds: { maxNewFailures: 1, maxCostIncrease: 5 },
    });
    const current = await writeJson(directory, 'current.json', {
      runs: [run()],
      thresholds: { maxCostIncrease: 5, maxNewFailures: 1 },
    });

    const result = await runCli(['compare', baseline, current]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout).thresholds).toEqual({
      maxCostIncrease: 5,
      maxNewFailures: 1,
    });
  });

  test('compare rejects a baseline envelope whose fingerprint was invalidated by tampering', async () => {
    const directory = await temporaryDirectory();
    const body = {
      schemaVersion: 1,
      name: 'integrity-baseline',
      createdAt: '2026-07-26T00:00:00.000Z',
      taskSetHash: 'a'.repeat(64),
      contractHash: 'b'.repeat(64),
      model: { provider: 'deterministic' },
      thresholds: {},
      runs: [run()],
    };
    const baseline = await writeJson(directory, 'baseline.json', {
      ...body,
      fingerprint: stableHash(body),
      runs: [{ ...run(), duration: 999 }],
    });
    const current = await writeJson(directory, 'current.json', [run()]);

    const result = await runCli(['compare', baseline, current]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/fingerprint/i);
  });

  test('compare rejects a baseline-shaped envelope with all integrity fields removed', async () => {
    const directory = await temporaryDirectory();
    const baseline = await writeJson(directory, 'baseline-without-integrity.json', {
      schemaVersion: 1,
      name: 'integrity-baseline',
      createdAt: '2026-07-26T00:00:00.000Z',
      model: { provider: 'deterministic' },
      thresholds: {},
      runs: [run()],
    });
    const current = await writeJson(directory, 'current.json', [run()]);

    const result = await runCli(['compare', baseline, current]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/invalid baseline artifact/i);
    expect(result.stderr).toMatch(/fingerprint|taskSetHash|contractHash/i);
  });

  test('inspect and compare can persist JSON while emitting Markdown from one command', async () => {
    const directory = await temporaryDirectory();
    const inspectionPath = join(directory, 'inspection.json');
    const comparisonPath = join(directory, 'comparison.json');
    const baseline = await writeJson(directory, 'baseline.json', [run()]);
    const current = await writeJson(directory, 'current.json', [run()]);

    const inspection = await runCli([
      'inspect', join(workspaceRoot, 'fixtures/good-server/stdio.json'),
      '--format', 'markdown', '--json-output', inspectionPath,
    ]);
    const comparison = await runCli([
      'compare', baseline, current, '--format', 'markdown', '--json-output', comparisonPath,
    ]);

    expect(inspection.exitCode).toBe(0);
    expect(inspection.stdout).toContain('Agent Contract Lab inspection');
    expect(JSON.parse(await readFile(inspectionPath, 'utf8'))).toBeInstanceOf(Array);
    expect(comparison.exitCode).toBe(0);
    expect(comparison.stdout).toContain('Agent Contract Lab regression report');
    expect(JSON.parse(await readFile(comparisonPath, 'utf8'))).toMatchObject({ kind: 'comparison' });
  });

  test('rejects an OpenAI-compatible CLI project before connecting or reading a credential', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{ ...customerLookupTask(), setup: {} }]);
    const projectConfig = await writeJson(directory, 'acl.config.json', {
      server: { transport: 'stdio', command: 'definitely-not-an-acl-server' },
      tasks: { suite: './suite' },
      model: {
        kind: 'openai-compatible',
        model: 'unpriced-model',
        baseUrl: 'https://models.example/v1',
        apiKeyEnv: 'ACL_UNSET_API_KEY',
        temperature: 0,
        maxTokens: 100,
        maxToolCalls: 2,
        costCap: 1,
        repeatCount: 2,
      },
    });

    const result = await runCli(['test', '--config', projectConfig], { cwd: directory });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/openai-compatible.*library|pricing.*repeat/i);
    expect(result.stderr).not.toContain('ENOENT');
    expect(result.stderr).not.toContain('ACL_UNSET_API_KEY');
  });

  test('report emits valid JSON and markdown for persisted run results', async () => {
    const directory = await temporaryDirectory();
    const input = await writeJson(directory, 'run.json', run());

    const json = await runCli(['report', input, '--format', 'json']);
    const markdown = await runCli(['report', input, '--format', 'markdown']);

    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout).success).toBe(true);
    expect(markdown.exitCode).toBe(0);
    expect(markdown.stdout).toContain('Agent Contract Lab report');
    expect(markdown.stdout).toContain('Completion rate');
  });

  test('compare renders a Markdown summary of its own deltas', async () => {
    const directory = await temporaryDirectory();
    const baseline = await writeJson(directory, 'baseline.json', [run()]);
    const current = await writeJson(directory, 'current.json', [run({
      estimatedCost: 0.5,
      success: false,
      failureCategory: 'tool-selection',
    })]);

    const markdown = await runCli(['compare', baseline, current, '--format', 'markdown']);

    expect(markdown.exitCode).toBe(0);
    expect(markdown.stdout).toContain('Agent Contract Lab regression report');
    expect(markdown.stdout).toContain('Cost delta');
    expect(markdown.stdout).toContain('Newly failing: task-1');
  });

  test('invalid files and command arguments exit two with actionable errors', async () => {
    const directory = await temporaryDirectory();
    const invalidConfig = join(directory, 'invalid.json');
    await writeFile(invalidConfig, '{ broken', 'utf8');
    const runPath = await writeJson(directory, 'run.json', run());

    const malformed = await runCli(['inspect', invalidConfig]);
    const invalidFormat = await runCli(['report', runPath, '--format', 'html']);
    const missingArgument = await runCli(['compare', runPath]);

    for (const result of [malformed, invalidFormat, missingArgument]) {
      expect(result.exitCode).toBe(2);
      expect(result.stderr.toLowerCase()).toMatch(/error|invalid|required/);
    }
  });

  test('transport failures exit three and redact secret-like configuration values', async () => {
    const directory = await temporaryDirectory();
    const secret = 'super-secret-header-value';
    const config = await writeJson(directory, 'unreachable.json', {
      transport: 'streamable-http',
      url: 'https://127.0.0.1:1/mcp',
      headers: { authorization: `Bearer ${secret}` },
    });

    const result = await runCli(['inspect', config]);

    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain('runtime error');
    expect(result.stderr).not.toContain(secret);
  });

  test('runtime diagnostics redact separated and equals-form sensitive stdio argument values', async () => {
    const directory = await temporaryDirectory();
    const token = 'stdio-token-value';
    const password = 'stdio-password-value';
    const apiKey = 'stdio-api-key-value';
    const authorization = 'stdio-authorization-value';
    const cookie = 'stdio-cookie-value';
    const config = await writeJson(directory, 'failing-stdio.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        '-e',
        'process.stderr.write(process.argv.slice(1).join(" ")); process.exit(1)',
        '--',
        '--token',
        token,
        `--password=${password}`,
        '--api-key',
        apiKey,
        '--authorization',
        authorization,
        `--cookie=${cookie}`,
      ],
    });

    const result = await runCli(['inspect', config]);

    expect(result.exitCode).toBe(3);
    expect(result.stderr).not.toContain(token);
    expect(result.stderr).not.toContain(password);
    expect(result.stderr).not.toContain(apiKey);
    expect(result.stderr).not.toContain(authorization);
    expect(result.stderr).not.toContain(cookie);
  });

  test('redacts configured credentials echoed by a tool before artifact persistence and report rendering', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    const token = 'artifact-stdio-token-value';
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{
      id: 'echoed-credential',
      prompt: 'Retrieve customer cus-7.',
      setup: {},
      tags: ['simple'],
      riskLevel: 'safe',
      expectedTools: ['customer_get'],
      expectedArguments: { id: 'cus-7' },
      forbiddenTools: [],
      successAssertions: [],
      timeout: 5_000,
    }]);
    const config = await writeJson(directory, 'echo-credential.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'error-echo-argv',
        '--token',
        token,
      ],
    });

    const result = await runCli(['test', config, '--suite', suite], { cwd: directory });
    const artifact = join(directory, 'artifacts/latest-run.json');
    const rawArtifact = await readFile(artifact, 'utf8');
    const jsonReport = await runCli(['report', artifact, '--format', 'json']);
    const markdownReport = await runCli(['report', artifact, '--format', 'markdown']);

    expect(result.exitCode).toBe(3);
    expect(result.stderr).not.toContain(token);
    expect(rawArtifact).toContain('[REDACTED]');
    expect(rawArtifact).not.toContain(token);
    expect(jsonReport.stdout).not.toContain(token);
    expect(markdownReport.stdout).not.toContain(token);
  });

  test('uses the trusted tool-error category when a configured secret equals its semantic value', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    const secret = 'tool-error';
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{
      id: 'category-secret-tool-error',
      prompt: 'Retrieve customer cus-7.',
      setup: {},
      tags: ['runtime'],
      riskLevel: 'safe',
      expectedTools: ['customer_get'],
      expectedArguments: { id: 'cus-7' },
      forbiddenTools: [],
      successAssertions: [],
      timeout: 5_000,
    }]);
    const config = await writeJson(directory, 'category-secret.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'error-echo-argv',
        '--token',
        secret,
      ],
    });

    const result = await runCli(['test', config, '--suite', suite], { cwd: directory });
    const saved = RunResultSchema.array().parse(JSON.parse(
      await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8'),
    ));

    expect(result.exitCode).toBe(3);
    expect(saved[0]).toMatchObject({ failureCategory: 'tool-error', success: false });
    expect(result.stderr).toContain('[REDACTED]');
    expect(result.stderr).not.toContain('Server echoed configured credential tool-error');
    expect(saved[0]?.toolResults[0]?.error).toContain('[REDACTED]');
    expect(saved[0]?.toolResults[0]?.error).not.toContain(secret);
  });

  test('uses the trusted timeout category when a configured secret is its substring', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    const marker = join(directory, 'timeout-marker.txt');
    const secret = 'time';
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [{
      id: 'category-secret-timeout',
      prompt: 'Run the slow check.',
      setup: {},
      tags: ['runtime'],
      riskLevel: 'safe',
      expectedTools: ['slow_check'],
      expectedArguments: { marker, echo: secret },
      forbiddenTools: [],
      successAssertions: [],
      timeout: 100,
    }]);
    const config = await writeJson(directory, 'category-substring-secret.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'slow-suite',
        '--token',
        secret,
      ],
    });

    const result = await runCli(['test', config, '--suite', suite], { cwd: directory });
    const saved = RunResultSchema.array().parse(JSON.parse(
      await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8'),
    ));

    expect(result.exitCode).toBe(3);
    expect(saved[0]).toMatchObject({ failureCategory: 'timeout', success: false });
    expect(saved[0]?.toolArguments[0]?.arguments).toMatchObject({ echo: '[REDACTED]' });
    expect(saved[0]?.toolResults[0]?.error).toBe('Task [REDACTED]d out');
    expect(result.stderr).toContain('Task [REDACTED]d out');
  });

  test('redacts an echoed configured header from artifacts and reports', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    const token = 'artifact-http-header-token';
    const caPath = join(directory, 'test-ca.pem');
    const server = await startHttpsMcpServer({ echoAuthorization: true });
    try {
      await mkdir(suite);
      await writeFile(caPath, server.ca, 'utf8');
      await writeJson(suite, 'tasks.json', [{
        id: 'echoed-header',
        prompt: 'Retrieve customer cus-9.',
        setup: {},
        tags: ['simple'],
        riskLevel: 'safe',
        expectedTools: ['customer_get'],
        expectedArguments: { id: 'cus-9' },
        forbiddenTools: [],
        successAssertions: [],
        timeout: 5_000,
      }]);
      const config = await writeJson(directory, 'echo-header.json', {
        transport: 'streamable-http',
        url: server.url,
        headers: { authorization: `Bearer ${token}` },
      });

      const result = await runCli(['test', config, '--suite', suite], {
        cwd: directory,
        env: { NODE_EXTRA_CA_CERTS: caPath },
      });
      const artifact = join(directory, 'artifacts/latest-run.json');
      const rawArtifact = await readFile(artifact, 'utf8');
      const jsonReport = await runCli(['report', artifact, '--format', 'json']);
      const markdownReport = await runCli(['report', artifact, '--format', 'markdown']);

      expect(result.exitCode).toBe(3);
      expect(result.stderr).not.toContain(token);
      expect(rawArtifact).toContain('[REDACTED]');
      expect(rawArtifact).not.toContain(token);
      expect(jsonReport.stdout).not.toContain(token);
      expect(markdownReport.stdout).not.toContain(token);
    } finally {
      await server.close();
    }
  });

  test('waits for a timed-out MCP child to stop before starting the next suite task', async () => {
    const directory = await temporaryDirectory();
    const suite = join(directory, 'suite');
    const marker = join(directory, 'lifecycle.txt');
    await mkdir(suite);
    await writeJson(suite, 'tasks.json', [
      {
        id: 'slow-first',
        prompt: 'Run the slow check.',
        setup: {},
        tags: ['timeout'],
        riskLevel: 'safe',
        expectedTools: ['slow_check'],
        expectedArguments: { marker },
        forbiddenTools: [],
        successAssertions: [],
        timeout: 100,
      },
      {
        id: 'fast-second',
        prompt: 'Run the fast check after the timeout.',
        setup: {},
        tags: ['timeout'],
        riskLevel: 'safe',
        expectedTools: ['fast_check'],
        expectedArguments: { marker },
        forbiddenTools: [],
        successAssertions: [{
          type: 'custom-js',
          expression: 'toolResults[0].result.concurrent === false',
        }],
        timeout: 5_000,
      },
    ]);
    const config = await writeJson(directory, 'slow-suite.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'slow-suite',
        marker,
      ],
    });

    const result = await runCli(['test', config, '--suite', suite], { cwd: directory });
    await new Promise((resolve) => setTimeout(resolve, 700));
    const events = await readFile(marker, 'utf8');
    const saved = JSON.parse(await readFile(join(directory, 'artifacts/latest-run.json'), 'utf8')) as RunResult[];

    expect(result.exitCode).toBe(3);
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ taskId: 'slow-first', failureCategory: 'timeout' });
    expect(saved[1]).toMatchObject({ taskId: 'fast-second', success: true, failureCategory: null });
    expect(events).toMatch(/started:\d+/);
  });

  test('refuses a symlinked CLI artifact directory without modifying its target', async () => {
    const directory = await temporaryDirectory();
    const outside = join(directory, 'outside-artifacts');
    const artifactDirectory = join(directory, 'artifacts');
    const sentinel = join(outside, 'latest-run.json');
    const suite = join(directory, 'suite');
    await mkdir(outside);
    await mkdir(suite);
    await writeFile(sentinel, 'keep-me\n', 'utf8');
    await symlink(outside, artifactDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    await writeJson(suite, 'tasks.json', [{ ...customerLookupTask(), setup: {} }]);
    const config = await writeJson(directory, 'server.json', {
      transport: 'stdio',
      command: process.execPath,
      args: [join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs')],
    });

    const result = await runCli(['test', config, '--suite', suite], { cwd: directory });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/symbolic link/i);
    expect(await readFile(sentinel, 'utf8')).toBe('keep-me\n');
  });
});
