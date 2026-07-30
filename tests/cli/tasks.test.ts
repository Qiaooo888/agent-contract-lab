import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { runCli, workspaceRoot } from './helpers.js';

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'acl-cli-tasks-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

async function taskServerConfig(
  directory: string,
  options: { marker?: string; secret?: string } = {},
): Promise<string> {
  const path = join(directory, 'server.json');
  await writeFile(path, `${JSON.stringify({
    transport: 'stdio',
    command: process.execPath,
    args: [
      join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
      'modern-tasks',
      ...(options.marker === undefined && options.secret === undefined
        ? []
        : [options.marker ?? join(directory, 'task-requests.jsonl')]),
      ...(options.secret === undefined ? [] : ['--token', options.secret]),
    ],
  }, null, 2)}\n`, 'utf8');
  return path;
}

function parseEvidence(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

describe('acl task lifecycle', () => {
  test('start emits the server-issued task id and completed result in stable evidence', async () => {
    const directory = await temporaryDirectory();
    const config = await taskServerConfig(directory);

    const result = await runCli([
      'task', 'start', 'task_immediate', '--server', config, '--args', '{"customerId":"cus-1"}',
    ]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(parseEvidence(result.stdout)).toEqual({
      schemaVersion: 1,
      operation: 'start',
      taskId: 'stdio-immediate',
      state: 'completed',
      inputRequests: null,
      inputAcknowledged: false,
      cancellationAcknowledged: false,
      result: { content: [{ type: 'text', text: 'done' }] },
      error: null,
    });
  });

  test('wait returns input_required without automatically sending task input', async () => {
    const directory = await temporaryDirectory();
    const marker = join(directory, 'task-requests.jsonl');
    const config = await taskServerConfig(directory, { marker });

    const result = await runCli(['task', 'wait', 'stdio-input', '--server', config]);

    expect(result.exitCode, result.stderr).toBe(0);
    const requests = await readFile(marker, 'utf8');
    expect(parseEvidence(result.stdout)).toMatchObject({
      operation: 'wait',
      taskId: 'stdio-input',
      state: 'input_required',
      inputRequests: {
        approval: { method: 'elicitation/create', params: { message: 'Approve?' } },
      },
      inputAcknowledged: false,
    });
    expect(requests).toContain('"method":"tasks/get"');
    expect(requests).not.toContain('"method":"tasks/update"');
  });

  test('input and cancel require explicit server-issued ids and emit acknowledgements', async () => {
    const directory = await temporaryDirectory();
    const config = await taskServerConfig(directory);

    const input = await runCli([
      'task', 'input', 'stdio-input', '--server', config, '--responses', '{"approval":true}',
    ]);
    const cancel = await runCli(['task', 'cancel', 'stdio-working', '--server', config]);

    expect(input.exitCode, input.stderr).toBe(0);
    expect(parseEvidence(input.stdout)).toMatchObject({
      operation: 'input', taskId: 'stdio-input', state: null, inputAcknowledged: true,
    });
    expect(cancel.exitCode, cancel.stderr).toBe(0);
    expect(parseEvidence(cancel.stdout)).toMatchObject({
      operation: 'cancel', taskId: 'stdio-working', state: null, cancellationAcknowledged: true,
    });
  });

  test('redacts every configured server secret from task state evidence', async () => {
    const directory = await temporaryDirectory();
    const secret = 'done';
    const config = await taskServerConfig(directory, { secret });

    const result = await runCli(['task', 'inspect', 'stdio-completed', '--server', config]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).not.toContain(secret);
    expect(result.stdout).toContain('[REDACTED]');
    expect(parseEvidence(result.stdout)).toMatchObject({
      operation: 'inspect', taskId: 'stdio-completed', state: 'completed',
    });
  });

  test('loads the task server from a project config and emits server task errors', async () => {
    const directory = await temporaryDirectory();
    const projectConfig = join(directory, 'acl.config.json');
    await writeFile(projectConfig, `${JSON.stringify({
      server: {
        transport: 'stdio',
        command: process.execPath,
        args: [
          join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
          'modern-tasks',
        ],
      },
    })}\n`, 'utf8');

    const result = await runCli(['task', 'inspect', 'stdio-failed', '--config', projectConfig]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseEvidence(result.stdout)).toMatchObject({
      operation: 'inspect',
      taskId: 'stdio-failed',
      state: 'failed',
      result: null,
      error: { code: -32603, message: 'fixture task failed' },
    });
  });

  test('rejects legacy servers with invalid-input exit code and redacted JSON error evidence', async () => {
    const directory = await temporaryDirectory();
    const secret = 'legacy-secret-must-not-leak';
    const config = join(directory, 'legacy.json');
    await writeFile(config, `${JSON.stringify({
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'older-protocol', '--token', secret,
      ],
    })}\n`, 'utf8');

    const result = await runCli(['task', 'inspect', 'server-task-1', '--server', config]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain(secret);
    expect(JSON.parse(result.stderr)).toMatchObject({
      schemaVersion: 1,
      operation: 'inspect',
      taskId: 'server-task-1',
      state: null,
      error: { message: expect.stringMatching(/does not support MCP Tasks/i) },
    });
  });

  test('uses runtime exit code and JSON error evidence when a task wait exceeds its deadline', async () => {
    const directory = await temporaryDirectory();
    const config = await taskServerConfig(directory);

    const result = await runCli([
      'task', 'wait', 'stdio-never', '--server', config, '--deadline', '20',
    ]);

    expect(result.exitCode).toBe(3);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({
      operation: 'wait',
      taskId: 'stdio-never',
      state: null,
      error: { message: expect.stringMatching(/deadline exceeded/i) },
    });
  });

  test.each([
    ['wait', ['task', 'wait', 'stdio-never', '--deadline', 'nope'], 'stdio-never'],
    ['input', ['task', 'input', 'stdio-input'], 'stdio-input'],
    ['inspect', ['task', 'inspect'], null],
  ] as const)('returns redacted JSON invalid-input evidence for parser failures in task %s', async (
    operation,
    args,
    taskId,
  ) => {
    const directory = await temporaryDirectory();
    const secret = 'task-parser-secret';
    const config = await taskServerConfig(directory, { secret });
    const result = await runCli([...args, '--server', config]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain(secret);
    expect(JSON.parse(result.stderr)).toMatchObject({
      schemaVersion: 1,
      operation,
      taskId,
      state: null,
      inputRequests: null,
      inputAcknowledged: false,
      cancellationAcknowledged: false,
      result: null,
      error: { message: expect.any(String) },
    });
  });

  test('rejects missing server selection and malformed JSON input with exit code two', async () => {
    const missing = await runCli(['task', 'inspect', 'server-task-1']);
    const malformed = await runCli([
      'task', 'start', 'task_immediate', '--server', 'unused.json', '--args', 'not-json',
    ]);

    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toMatch(/--server.*--config/i);
    expect(malformed.exitCode).toBe(2);
    expect(malformed.stderr).toMatch(/valid JSON/i);
  });

  test('task help exposes all lifecycle operations without accepting a client task id on start', async () => {
    const help = await runCli(['task', '--help']);
    const start = await runCli(['task', 'start', '--help']);

    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('start');
    expect(help.stdout).toContain('inspect');
    expect(help.stdout).toContain('input');
    expect(help.stdout).toContain('cancel');
    expect(help.stdout).toContain('wait');
    expect(start.stdout).toContain('<tool>');
    expect(start.stdout).not.toContain('<task-id>');
  });
});
