import { randomUUID } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { ValidationError } from './errors.js';

interface ArtifactWriteOptions {
  readonly overwrite: boolean;
  readonly label: string;
  readonly existsMessage?: string;
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

async function ensureRealDirectory(directory: string, label: string): Promise<string> {
  const absolute = resolve(directory);
  const root = parse(absolute).root;
  let current = root;
  for (const component of relative(root, absolute).split(sep).filter(Boolean)) {
    current = join(current, component);
    let status;
    try {
      status = await lstat(current);
    } catch (error) {
      if (errno(error) !== 'ENOENT') throw error;
      try {
        await mkdir(current);
      } catch (mkdirError) {
        if (errno(mkdirError) !== 'EEXIST') throw mkdirError;
      }
      status = await lstat(current);
    }
    if (status.isSymbolicLink()) {
      throw new ValidationError(`${label} must not contain a symbolic link: ${JSON.stringify(current)}`);
    }
    if (!status.isDirectory()) {
      throw new ValidationError(`${label} parent is not a directory: ${JSON.stringify(current)}`);
    }
  }
  return absolute;
}

export async function ensureSafeArtifactPath(path: string, label: string): Promise<string> {
  const absolute = resolve(path);
  await ensureRealDirectory(dirname(absolute), label);
  try {
    if ((await lstat(absolute)).isSymbolicLink()) {
      throw new ValidationError(`${label} must not be a symbolic link: ${JSON.stringify(absolute)}`);
    }
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    if (errno(error) !== 'ENOENT') throw error;
  }
  return absolute;
}

export async function writeArtifactFile(
  path: string,
  source: string,
  options: ArtifactWriteOptions,
): Promise<void> {
  const absolute = await ensureSafeArtifactPath(path, options.label);
  const temporaryPath = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, source, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (options.overwrite) {
      await rename(temporaryPath, absolute);
      return;
    }
    try {
      await link(temporaryPath, absolute);
    } catch (error) {
      if (errno(error) === 'EEXIST') {
        throw new ValidationError(
          options.existsMessage ?? `${options.label} ${JSON.stringify(path)} already exists`,
        );
      }
      throw error;
    }
  } finally {
    await unlink(temporaryPath).catch((error: unknown) => {
      if (errno(error) !== 'ENOENT') throw error;
    });
  }
}
