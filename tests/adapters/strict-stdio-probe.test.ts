import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { probeStdioServer } from '@acl/protocol-adapters';

const serverPath = fileURLToPath(new URL(
  '../../packages/protocol-adapters/test-helpers/stdio-server.mjs',
  import.meta.url,
));

function config(mode: string) {
  return {
    transport: 'stdio' as const,
    command: process.execPath,
    args: [serverPath, mode],
  };
}

describe('strict stdio modern discovery probe', () => {
  test('classifies the existing legacy SDK fixture without inferring from silence', async () => {
    await expect(probeStdioServer(config('good'), 1_000)).resolves.toEqual({ kind: 'legacy' });
  });

  test('accepts a valid modern discovery result', async () => {
    await expect(probeStdioServer(config('modern-discovery'), 1_000)).resolves.toMatchObject({
      kind: 'modern',
      discover: {
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
      },
    });
  });

  test('accepts only an explicit method-not-found response as legacy evidence', async () => {
    await expect(probeStdioServer(config('modern-unsupported'), 1_000))
      .resolves.toEqual({ kind: 'legacy' });
  });

  test.each([
    ['a malformed payload', 'modern-malformed'],
    ['a silent process', 'modern-timeout'],
    ['a process exit', 'modern-exit'],
  ])('fails closed on %s', async (_label, mode) => {
    await expect(probeStdioServer(config(mode), 100)).rejects.toThrow(/modern discovery probe/i);
  });
});
