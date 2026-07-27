import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { ProjectConfigSchema, loadProjectConfig } from '../../apps/cli/src/config.js';
import { runCli, workspaceRoot } from './helpers.js';

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'acl-init-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('acl init', () => {
  test('discovers tools but writes only safe non-secret templates', async () => {
    const directory = await temporaryDirectory();
    const output = join(directory, 'project');
    const secret = 'sk-init-must-not-persist';
    const serverConfig = join(directory, 'server.json');
    await writeFile(serverConfig, `${JSON.stringify({
      transport: 'stdio',
      command: process.execPath,
      args: [
        '--experimental-strip-types',
        'src/server.ts',
        '--transport=stdio',
        '--token',
        secret,
      ],
      cwd: join(workspaceRoot, 'fixtures/good-server'),
      localFixture: 'good',
    }, null, 2)}\n`, 'utf8');

    const result = await runCli(['init', serverConfig, '--output', output]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    const configSource = await readFile(join(output, 'acl.config.json'), 'utf8');
    const environmentSource = await readFile(join(output, '.env.example'), 'utf8');
    const catalog = JSON.parse(await readFile(join(output, 'acl.catalog.json'), 'utf8')) as unknown[];
    expect(configSource).toContain('"mode": "dry-run"');
    expect(configSource).toContain('"suite": "benchmark/tasks"');
    expect(configSource).not.toContain(secret);
    expect(environmentSource).not.toContain(secret);
    expect(environmentSource).not.toMatch(/sk-[A-Za-z0-9]/);
    expect(catalog.length).toBeGreaterThan(0);
    expect(ProjectConfigSchema.parse(JSON.parse(configSource))).toMatchObject({
      model: { kind: 'deterministic' },
      localFixture: 'good',
    });
  });

  test('refuses to replace a non-empty template unless force is supplied', async () => {
    const directory = await temporaryDirectory();
    const target = join(directory, 'acl.config.json');
    await writeFile(target, 'keep-me\n', 'utf8');

    const refused = await runCli([
      'init',
      join(workspaceRoot, 'fixtures/good-server/stdio.json'),
      '--output',
      directory,
    ]);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain('non-empty');
    expect(await readFile(target, 'utf8')).toBe('keep-me\n');

    const replaced = await runCli([
      'init',
      join(workspaceRoot, 'fixtures/good-server/stdio.json'),
      '--output',
      directory,
      '--force',
    ]);
    expect(replaced.exitCode).toBe(0);
    expect(await readFile(target, 'utf8')).toContain('"mode": "dry-run"');
  });

  test('does not overwrite a target created while tool discovery is in progress', async () => {
    const directory = await temporaryDirectory();
    const output = join(directory, 'project');
    const target = join(output, 'acl.config.json');
    await mkdir(output);
    const serverConfig = join(directory, 'racing-server.json');
    await writeFile(serverConfig, `${JSON.stringify({
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(workspaceRoot, 'packages/protocol-adapters/test-helpers/stdio-server.mjs'),
        'create-target-on-list',
        target,
      ],
    })}\n`, 'utf8');

    const result = await runCli(['init', serverConfig, '--output', output]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('non-empty');
    expect(await readFile(target, 'utf8')).toBe('created-during-discovery\n');
  });

  test('force rejects a symlinked output directory without writing through to its target', async () => {
    const directory = await temporaryDirectory();
    const output = join(directory, 'project');
    const outside = join(directory, 'outside-project');
    const outsideConfig = join(outside, 'acl.config.json');
    await mkdir(outside);
    await writeFile(outsideConfig, 'keep-me\n', 'utf8');
    await symlink(outside, output, process.platform === 'win32' ? 'junction' : 'dir');

    const result = await runCli([
      'init', join(workspaceRoot, 'fixtures/good-server/stdio.json'), '--output', output, '--force',
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/symbolic link/i);
    expect(await readFile(outsideConfig, 'utf8')).toBe('keep-me\n');
  });

  test('loads project-relative server working directories and rejects confirmation in automation', async () => {
    const directory = await temporaryDirectory();
    const configPath = join(directory, 'acl.config.json');
    await writeFile(configPath, `${JSON.stringify({
      server: { transport: 'stdio', command: 'node', cwd: './server' },
      safety: { mode: 'require-confirmation' },
      tasks: { suite: './custom-tasks' },
    })}\n`, 'utf8');

    const loaded = await loadProjectConfig(configPath);

    expect(loaded.directory).toBe(directory);
    expect(loaded.config.server).toMatchObject({ cwd: join(directory, 'server') });
    expect(loaded.config.tasks.suite).toBe(join(directory, 'custom-tasks'));
    await expect(loadProjectConfig(configPath, { automation: true }))
      .rejects.toThrow('require-confirmation');
  });

  test.each([
    [{ unsupportedThreshold: 0 }, /unrecognized/i],
    [{ maxNewFailures: -1 }, /greater than or equal to 0/i],
  ])('rejects project thresholds that compare cannot enforce: %j', async (thresholds, message) => {
    const directory = await temporaryDirectory();
    const configPath = join(directory, 'acl.config.json');
    await writeFile(configPath, `${JSON.stringify({
      server: { transport: 'stdio', command: 'node' },
      thresholds,
    })}\n`, 'utf8');

    await expect(loadProjectConfig(configPath)).rejects.toThrow(message);
  });
});
