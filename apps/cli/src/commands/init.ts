import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { redactSensitiveData, type JsonValue, type NormalizedTool } from '@acl/core';
import { discoverTools, ServerConfigSchema } from '@acl/protocol-adapters';
import { ProjectConfigSchema, type ProjectConfig } from '../config.js';
import { ValidationError } from '../errors.js';
import { loadServerConfig } from '../io.js';
import { ensureSafeArtifactPath, writeArtifactFile } from '../artifacts.js';

function safeServerConfig(server: ProjectConfig['server']): ProjectConfig['server'] {
  if (server.transport === 'streamable-http') {
    const url = new URL(server.url);
    url.username = '';
    url.password = '';
    for (const name of [...url.searchParams.keys()]) {
      if (/authorization|credential|key|password|secret|token/i.test(name)) url.searchParams.delete(name);
    }
    return {
      ...server,
      url: url.toString(),
      headers: Object.fromEntries(Object.keys(server.headers).map((name) => [name, '[REDACTED]'])),
    };
  }
  const args = [...server.args];
  const sensitiveFlag = /^--?[^=]*(?:authorization|cookie|credential|key|pass(?:word|phrase)?|pwd|secret|token)[^=]*(?:=(.*))?$/i;
  for (let index = 0; index < args.length; index += 1) {
    const match = sensitiveFlag.exec(args[index]!);
    if (!match) continue;
    if (match[1] !== undefined) {
      args[index] = args[index]!.slice(0, args[index]!.indexOf('=') + 1) + '[REDACTED]';
    } else if (args[index + 1] !== undefined) {
      args[index + 1] = '[REDACTED]';
      index += 1;
    }
  }
  return { ...server, args };
}

async function rejectNonEmpty(paths: readonly string[], force: boolean): Promise<void> {
  if (force) return;
  for (const path of paths) {
    await ensureSafeArtifactPath(path, 'Generated project artifact');
    try {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new ValidationError(`Generated project artifact must not be a symbolic link: ${JSON.stringify(path)}`);
      }
      if ((await readFile(path)).byteLength > 0) {
        throw new ValidationError(`Refusing to replace non-empty target file ${JSON.stringify(path)}; use --force`);
      }
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function safeCatalog(tools: readonly NormalizedTool[], secrets: readonly string[]): JsonValue {
  return redactSensitiveData(tools.map((tool) => ({
    name: tool.name,
    contractHash: tool.contractHash,
    sourceProtocolVersion: tool.sourceProtocolVersion,
    transport: tool.transport,
  })), { sensitiveValues: secrets });
}

async function writeProtected(path: string, source: string, force: boolean): Promise<void> {
  if (!force) await rejectNonEmpty([path], false);
  await writeArtifactFile(path, source, {
    overwrite: true,
    label: 'Generated project artifact',
    ...(force ? {} : {
      existsMessage: `Refusing to replace non-empty target file ${JSON.stringify(path)}; use --force`,
    }),
  });
}

export async function runInit(
  serverConfigPath: string,
  outputDirectory: string,
  force = false,
): Promise<number> {
  const loaded = await loadServerConfig(serverConfigPath);
  const server = ServerConfigSchema.parse(loaded.config);
  const targets = [
    join(outputDirectory, 'acl.config.json'),
    join(outputDirectory, '.env.example'),
    join(outputDirectory, 'acl.catalog.json'),
  ];
  await rejectNonEmpty(targets, force);
  const discovery = await discoverTools(server);
  try {
    const project = ProjectConfigSchema.parse({
      schemaVersion: 1,
      server: safeServerConfig(server),
      ...(loaded.fixtureStyle === undefined ? {} : { localFixture: loaded.fixtureStyle }),
      safety: { mode: 'dry-run' },
      model: { kind: 'deterministic' },
      execution: { timeoutMs: 30_000, repeatCount: 1, continueOnError: false },
      tasks: { suite: 'benchmark/tasks' },
      thresholds: {},
    });
    await writeProtected(targets[0]!, `${JSON.stringify(project, null, 2)}\n`, force);
    await writeProtected(
      targets[1]!,
      '# Add environment variable names to acl.config.json; keep values in your local environment.\nACL_OPENAI_API_KEY=\n',
      force,
    );
    await writeProtected(
      targets[2]!,
      `${JSON.stringify(safeCatalog(discovery.tools, loaded.secrets), null, 2)}\n`,
      force,
    );
  } finally {
    await discovery.close();
  }
  return 0;
}
