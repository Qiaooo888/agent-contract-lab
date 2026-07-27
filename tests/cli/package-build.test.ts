import { exec, execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { workspaceRoot } from './helpers.js';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

test('build:cli emits an executable command that prints all supported commands', async () => {
  if (process.platform === 'win32') {
    await execAsync('pnpm.cmd run build:cli', { cwd: workspaceRoot, windowsHide: true });
  } else {
    await execFileAsync('pnpm', ['run', 'build:cli'], {
      cwd: workspaceRoot,
      windowsHide: true,
    });
  }

  const result = await execFileAsync(process.execPath, ['apps/cli/dist/index.js', '--help'], {
    cwd: workspaceRoot,
    windowsHide: true,
  });

  expect(result.stdout).toContain('baseline');
  expect(result.stdout).toContain('init');

  const packageJson = JSON.parse(
    await readFile(resolve(workspaceRoot, 'apps/cli/package.json'), 'utf8'),
  ) as { dependencies?: Record<string, string> };
  expect(packageJson.dependencies).toBeUndefined();

  const installDirectory = await mkdtemp(join(tmpdir(), 'acl-cli-package-'));
  try {
    const installedEntry = join(installDirectory, 'index.js');
    await copyFile(resolve(workspaceRoot, 'apps/cli/dist/index.js'), installedEntry);
    const installedResult = await execFileAsync(process.execPath, [installedEntry, '--help'], {
      cwd: installDirectory,
      windowsHide: true,
    });
    expect(installedResult.stdout).toContain('baseline');
    expect(installedResult.stdout).toContain('init');
  } finally {
    await rm(installDirectory, { recursive: true, force: true });
  }
});
