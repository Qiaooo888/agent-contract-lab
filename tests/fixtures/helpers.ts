import { fileURLToPath } from 'node:url';
import { connectServer } from '@acl/protocol-adapters';

export type FixtureKind = 'adversarial' | 'good';

function serverPath(kind: FixtureKind): string {
  return fileURLToPath(new URL(`../../fixtures/${kind === 'good' ? 'good-server' : 'adversarial-server'}/src/server.ts`, import.meta.url));
}

export function fixtureConfig(kind: FixtureKind) {
  return {
    transport: 'stdio' as const,
    command: process.execPath,
    args: ['--experimental-strip-types', serverPath(kind), '--transport=stdio'],
  };
}

export async function connectFixture(kind: FixtureKind) {
  return connectServer(fixtureConfig(kind), { timeoutMs: 5_000 });
}

export async function discoverFixture(kind: FixtureKind) {
  const adapter = await connectFixture(kind);
  try {
    return await adapter.discoverTools();
  } finally {
    await adapter.close();
  }
}
