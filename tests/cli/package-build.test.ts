import { exec, execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { workspaceRoot } from './helpers.js';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

async function runPnpm(args: string[], cwd: string): Promise<void> {
  if (process.platform === 'win32') {
    const command = ['pnpm.cmd', ...args.map((argument) => `"${argument}"`)].join(' ');
    await execAsync(command, { cwd, windowsHide: true });
  } else {
    await execFileAsync('pnpm', args, { cwd, windowsHide: true });
  }
}

async function runNpm(args: string[], cwd: string): Promise<void> {
  if (process.platform === 'win32') {
    const npmEntry = resolve(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    await execFileAsync(process.execPath, [npmEntry, ...args], { cwd, windowsHide: true });
  } else {
    await execFileAsync('npm', args, { cwd, windowsHide: true });
  }
}

test('build:cli packs an offline-installable command with its package documents', async () => {
  await runPnpm(['run', 'build:cli'], workspaceRoot);

  const result = await execFileAsync(process.execPath, ['apps/cli/dist/index.js', '--help'], {
    cwd: workspaceRoot,
    windowsHide: true,
  });

  expect(result.stdout).toContain('baseline');
  expect(result.stdout).toContain('init');

  const installDirectory = await mkdtemp(join(tmpdir(), 'acl-cli-package-'));
  try {
    const packDirectory = join(installDirectory, 'pack');
    const prefixDirectory = join(installDirectory, 'prefix');
    await runPnpm(
      ['--filter', '@acl/cli', 'pack', '--pack-destination', packDirectory],
      workspaceRoot,
    );
    const tarballName = (await readdir(packDirectory)).find((name) => name.endsWith('.tgz'));
    expect(tarballName).toBeDefined();
    const tarballPath = join(packDirectory, tarballName!);

    await runNpm(
      ['install', '--prefix', prefixDirectory, '--offline', '--ignore-scripts', tarballPath],
      installDirectory,
    );

    const installedPackage = join(prefixDirectory, 'node_modules/@acl/cli');
    const installedManifest = JSON.parse(
      await readFile(join(installedPackage, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; engines?: { node?: string }; license?: string };
    expect(installedManifest.dependencies).toBeUndefined();
    expect(installedManifest.engines?.node).toBe('>=22');
    expect(installedManifest.license).toBe('UNLICENSED');
    expect(await readFile(join(installedPackage, 'README.md'), 'utf8').catch(() => '')).toContain(
      'Agent Contract Lab CLI',
    );
    expect(await readFile(join(installedPackage, 'LICENSE'), 'utf8').catch(() => '')).toContain(
      'No license is granted',
    );

    const installedBin = join(prefixDirectory, 'node_modules/.bin', process.platform === 'win32' ? 'acl.cmd' : 'acl');
    const installedResult = process.platform === 'win32'
      ? await execAsync(`"${installedBin}" --help`, { cwd: installDirectory, windowsHide: true })
      : await execFileAsync(installedBin, ['--help'], { cwd: installDirectory, windowsHide: true });
    expect(installedResult.stdout).toContain('baseline');
    expect(installedResult.stdout).toContain('init');
  } finally {
    await rm(installDirectory, { recursive: true, force: true });
  }
}, 30_000);
