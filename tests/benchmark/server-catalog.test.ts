import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadBenchCatalog, type BenchServer } from '@acl/bench-catalog';

const catalogDirectory = resolve('benchmark/servers');

function groupVerified(entries: readonly BenchServer[], category: BenchServer['category']): BenchServer[] {
  return entries.filter((entry) => entry.status === 'verified' && entry.category === category);
}

describe('real MCP server catalogue', () => {
  test('contains the approved public and local composition in the required categories', async () => {
    const entries = await loadBenchCatalog(catalogDirectory);
    const publicVerified = entries.filter((entry) => entry.status === 'verified' && entry.origin === 'public');
    const localTargets = entries.filter((entry) => entry.status === 'verified' && entry.origin === 'local-mock');

    expect(publicVerified).toHaveLength(11);
    expect(localTargets).toHaveLength(19);
    expect(groupVerified(entries, 'readonly')).toHaveLength(10);
    expect(groupVerified(entries, 'medium')).toHaveLength(10);
    expect(groupVerified(entries, 'complex')).toHaveLength(10);
  });

  test('links every verified server to a reproducibility record', async () => {
    const entries = await loadBenchCatalog(catalogDirectory);
    const verified = entries.filter((entry) => entry.status === 'verified');

    expect(verified.every((entry) => entry.evidencePath)).toBe(true);
    await Promise.all(verified.map((entry) => access(resolve(entry.evidencePath!))));
  });
});
