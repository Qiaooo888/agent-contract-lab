import { access, readFile } from 'node:fs/promises';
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
    await Promise.all(verified.map((entry) => access(resolve(catalogDirectory, entry.evidencePath!))));
  });

  test('pins every public reproduction to an immutable image and locked package integrity', async () => {
    const entries = await loadBenchCatalog(catalogDirectory);
    const publicVerified = entries.filter((entry) => entry.status === 'verified' && entry.origin === 'public');

    for (const entry of publicVerified) {
      const evidence = JSON.parse(await readFile(resolve(catalogDirectory, entry.evidencePath!), 'utf8')) as {
        package: string;
        packageIntegrity: string;
        configPath: string;
        isolation: { imageName: string; imageDigest: string };
        imageBuild: { dockerfilePath: string; packageLockPath: string };
      };
      const config = JSON.parse(await readFile(resolve(catalogDirectory, evidence.configPath), 'utf8')) as { args: string[] };
      const packageLock = JSON.parse(await readFile(resolve(catalogDirectory, evidence.imageBuild.packageLockPath), 'utf8')) as {
        packages: Record<string, { version?: string; integrity?: string }>;
      };
      const separator = evidence.package.lastIndexOf('@');
      const packageName = evidence.package.slice(0, separator);
      const packageVersion = evidence.package.slice(separator + 1);
      const lockedPackage = packageLock.packages[`node_modules/${packageName}`];
      const dockerfile = await readFile(resolve(catalogDirectory, evidence.imageBuild.dockerfilePath), 'utf8');

      expect(config.args).toContain('--pull=never');
      expect(config.args).toContain(evidence.isolation.imageDigest);
      expect(lockedPackage).toMatchObject({ version: packageVersion, integrity: evidence.packageIntegrity });
      expect(dockerfile).toMatch(/\bnpm ci\b/);
    }
  });

  test('keeps exclusion rationale and replacement links bidirectional and machine-readable', async () => {
    const entries = await loadBenchCatalog(catalogDirectory);
    const excluded = entries.filter((entry) => entry.status === 'excluded');
    const replacements = entries.filter((entry) => entry.status === 'replacement');
    const byId = new Map(entries.map((entry) => [entry.id, entry]));

    expect(excluded).toHaveLength(41);
    expect(replacements.length).toBeGreaterThan(0);
    for (const entry of excluded) {
      expect(entry.exclusion?.rationale).toBeTruthy();
      expect(entry.exclusion?.replacementIds).toBeInstanceOf(Array);
      expect(entry.exclusion?.replacementIds.length).toBeGreaterThan(0);
      for (const replacementId of entry.exclusion?.replacementIds ?? []) {
        const replacement = byId.get(replacementId);
        if (replacement?.status === 'replacement') {
          expect(replacement.replacement?.replaces).toContain(entry.id);
        } else {
          expect(entry.exclusion?.compositionException).toBe('approved-local-target');
          expect(replacement).toMatchObject({ origin: 'local-mock', status: 'verified' });
          expect(replacement?.compositionReplacement?.replaces).toContain(entry.id);
        }
      }
    }
  });

  test('gives all 19 local targets unique evidence-backed scopes', async () => {
    const entries = await loadBenchCatalog(catalogDirectory);
    const localTargets = entries.filter((entry) => entry.status === 'verified' && entry.origin === 'local-mock');
    const profiles = localTargets.map((entry) => entry.targetProfile);

    expect(new Set(profiles).size).toBe(19);
    for (const entry of localTargets) {
      const evidence = JSON.parse(await readFile(resolve(catalogDirectory, entry.evidencePath!), 'utf8')) as {
        tools: Array<{ name: string }>;
      };
      const evidenceTools = new Set(evidence.tools.map((tool) => tool.name));

      expect(entry.profileScope?.toolNames.length).toBeGreaterThan(1);
      expect(entry.profileScope?.toolNames.every((tool) => evidenceTools.has(tool))).toBe(true);
      expect(entry.profileScope?.kind).toBe(entry.category === 'medium' ? 'domain-contract' : 'multi-step-flow');
    }
  });
});
