import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  AdjudicationSchema,
  BatchBudgetSchema,
  BenchDiscoveryEvidenceSchema,
  BenchServerSchema,
  BenchTaskSchema,
  loadBenchCatalog,
  validateTaskDistribution,
} from '@acl/bench-catalog';

const verifiedServer = {
  schemaVersion: 1,
  id: 'local-contract-server',
  origin: 'public',
  category: 'readonly',
  source: 'https://example.test/local-contract-server',
  revision: 'abc123',
  license: 'MIT',
  transport: 'stdio',
  safetyMode: 'mock',
  authentication: 'none',
  status: 'verified',
  reproductionCommand: 'pnpm start:mock',
  discoveredToolCount: 3,
  contractHash: 'sha256:abc123',
  evidencePath: 'artifacts/contract-bench/local-contract-server.json',
};

const localMockTarget = {
  ...verifiedServer,
  id: 'local-customer-flow',
  origin: 'local-mock',
  category: 'complex',
  source: 'https://local.invalid/agent-contract-lab-fixture',
  license: 'LOCAL-ONLY-NOT-DISTRIBUTED',
  safetyMode: 'mock',
  targetProfile: 'customer-invoice-flow',
  profileScope: {
    kind: 'multi-step-flow',
    toolNames: ['customer_lookup', 'invoice_create'],
  },
};

const task = {
  schemaVersion: 1,
  id: 'find-a-local-record',
  serverId: verifiedServer.id,
  category: 'simple',
  prompt: 'Find the record with identifier A-123.',
  assertions: [{ type: 'tool-call', tool: 'record_lookup' }],
  riskLevel: 'safe',
  safetyMode: 'mock',
};

async function writePublicEvidenceFixture(
  directory: string,
  evidenceOverrides: Record<string, unknown> = {},
): Promise<{ manifest: typeof verifiedServer; evidencePath: string }> {
  const assetDirectory = join(directory, 'assets');
  const evidencePath = join(assetDirectory, 'evidence.json');
  const configPath = join(assetDirectory, 'config.json');
  const packageLockPath = join(assetDirectory, 'package-lock.json');
  const dockerfilePath = join(assetDirectory, 'Dockerfile');
  const imageDigest = `sha256:${'1'.repeat(64)}`;
  const contractHash = 'sha256:825810b336077dfb4a7719cad34006c5c9bafff5a9c83f0afbfc38fa87034f92';
  const packageIntegrity = 'sha512-r8FojBJp+Rl/l75GG0LchaSHM8o9pzbLMEuZx5R6R+d8lv1dlyPUaf0PjhZ99gcqz6xaHFQh5K/OGz5sPdYrow==';
  const evidence = {
    schemaVersion: 1,
    origin: 'public',
    serverId: verifiedServer.id,
    verifiedAt: '2026-07-28T00:00:00Z',
    registryName: 'io.example/server',
    sourceRevision: verifiedServer.revision,
    sourceLastMaintainedAt: '2026-07-27T00:00:00Z',
    license: verifiedServer.license,
    source: verifiedServer.source,
    package: '@mukundakatta/agentcast-mcp@0.1.0',
    packageIntegrity,
    configPath,
    imageBuild: { dockerfilePath, packageLockPath },
    isolation: {
      imageName: 'acl-bench-fixture',
      imageDigest,
      network: 'none',
      readOnlyRoot: true,
      capabilities: 'none',
      noNewPrivileges: true,
      pids: 64,
      memory: '256m',
      cpus: 0.5,
    },
    sourceProtocolVersion: '2025-11-25',
    discoveredToolCount: 1,
    contractHash,
    tools: [{ name: 'fixture_lookup', contractHash: '0'.repeat(64) }],
    result: 'acl-discovery-succeeded',
    ...evidenceOverrides,
  };
  const manifest = {
    ...verifiedServer,
    contractHash,
    discoveredToolCount: 1,
    evidencePath,
  };
  const packageLock = {
    name: 'acl-bench-fixture',
    version: '1.0.0',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { dependencies: { '@mukundakatta/agentcast-mcp': '0.1.0' } },
      'node_modules/@mukundakatta/agentcast-mcp': {
        version: '0.1.0',
        resolved: 'https://registry.npmjs.org/@mukundakatta/agentcast-mcp/-/agentcast-mcp-0.1.0.tgz',
        integrity: packageIntegrity,
      },
    },
  };

  await mkdir(assetDirectory);
  await Promise.all([
    writeFile(evidencePath, JSON.stringify(evidence), 'utf8'),
    writeFile(configPath, JSON.stringify({
      transport: 'stdio',
      command: 'docker',
      args: ['run', '--pull=never', imageDigest, 'mcp-agentcast'],
    }), 'utf8'),
    writeFile(packageLockPath, JSON.stringify(packageLock), 'utf8'),
    writeFile(dockerfilePath, `FROM node:22-alpine@sha256:${'f'.repeat(64)}\nRUN npm ci\n`, 'utf8'),
  ]);
  return { manifest, evidencePath };
}

async function writeLocalEvidenceFixture(directory: string): Promise<{ manifest: typeof localMockTarget }> {
  const assetDirectory = join(directory, 'local-assets');
  const evidencePath = join(assetDirectory, 'evidence.json');
  const configPath = join(assetDirectory, 'config.json');
  const contractHash = 'sha256:8d12275a91d3dd0bb427337e619efd30d366b58fcdda40a1013989e95a4e36cc';
  const revision = 'fixture-revision';
  await mkdir(assetDirectory);
  await writeFile(evidencePath, JSON.stringify({
    schemaVersion: 1,
    origin: 'local-mock',
    fixture: 'good',
    verifiedAt: '2026-07-28T00:00:00Z',
    source: localMockTarget.source,
    sourceRevision: revision,
    sourceLastMaintainedAt: '2026-07-27T00:00:00Z',
    license: localMockTarget.license,
    configPath,
    sourceProtocolVersion: '2025-11-25',
    discoveredToolCount: 2,
    contractHash,
    tools: [
      { name: 'customer_lookup', contractHash: '0'.repeat(64) },
      { name: 'invoice_create', contractHash: '1'.repeat(64) },
    ],
    result: 'acl-discovery-succeeded',
  }), 'utf8');
  await writeFile(configPath, JSON.stringify({ transport: 'stdio', command: 'node', args: ['fixture.js'] }), 'utf8');
  return {
    manifest: {
      ...localMockTarget,
      revision,
      discoveredToolCount: 2,
      contractHash,
      evidencePath,
    },
  };
}

describe('benchmark catalog schemas', () => {
  test('accepts exactly the legacy and modern MCP discovery revisions', () => {
    const evidence = {
      schemaVersion: 1,
      origin: 'local-mock',
      fixture: 'good',
      verifiedAt: '2026-07-30T00:00:00Z',
      source: 'https://local.invalid/fixture',
      sourceRevision: 'fixture-revision',
      sourceLastMaintainedAt: '2026-07-30T00:00:00Z',
      license: 'LOCAL-ONLY-NOT-DISTRIBUTED',
      configPath: 'fixtures/good-server/stdio.json',
      sourceProtocolVersion: '2026-07-28',
      discoveredToolCount: 1,
      contractHash: 'sha256:825810b336077dfb4a7719cad34006c5c9bafff5a9c83f0afbfc38fa87034f92',
      tools: [{ name: 'fixture_lookup', contractHash: '0'.repeat(64) }],
      result: 'acl-discovery-succeeded',
    };

    expect(BenchDiscoveryEvidenceSchema.parse(evidence)).toMatchObject({ sourceProtocolVersion: '2026-07-28' });
    expect(() => BenchDiscoveryEvidenceSchema.parse({ ...evidence, sourceProtocolVersion: '2026-03-26' })).toThrow();
  });

  test('requires complete metadata and verification evidence for verified servers', () => {
    expect(() => BenchServerSchema.parse({ id: 'x', category: 'readonly' })).toThrow();
    expect(() => BenchServerSchema.parse({ ...verifiedServer, unexpected: true })).toThrow();
    expect(() => BenchServerSchema.parse({ ...verifiedServer, origin: undefined })).toThrow();
    expect(() => BenchServerSchema.parse({
      ...verifiedServer,
      reproductionCommand: undefined,
    })).toThrow();
    expect(BenchServerSchema.parse(verifiedServer)).toEqual(verifiedServer);
  });

  test('separates public servers from explicitly local mock targets', () => {
    expect(BenchServerSchema.parse(localMockTarget)).toEqual(localMockTarget);
    expect(() => BenchServerSchema.parse({ ...verifiedServer, targetProfile: 'must-not-be-public' })).toThrow();
    expect(() => BenchServerSchema.parse({ ...localMockTarget, targetProfile: undefined })).toThrow();
    expect(() => BenchServerSchema.parse({ ...localMockTarget, authentication: 'disposable-env' })).toThrow();
    expect(() => BenchServerSchema.parse({ ...localMockTarget, source: verifiedServer.source })).toThrow();
    expect(() => BenchServerSchema.parse({ ...verifiedServer, source: localMockTarget.source })).toThrow();
  });

  test('requires an SPDX license for verified public servers', () => {
    expect(() => BenchServerSchema.parse({ ...verifiedServer, license: 'NOASSERTION' })).toThrow();
    expect(() => BenchServerSchema.parse({ ...verifiedServer, license: 'not an SPDX license' })).toThrow();
    expect(BenchServerSchema.parse({ ...verifiedServer, license: 'Apache-2.0' }).license).toBe('Apache-2.0');
  });

  test('requires machine-readable exclusion rationale and replacement links', () => {
    const excluded = {
      ...verifiedServer,
      status: 'excluded',
      reproductionCommand: undefined,
      discoveredToolCount: undefined,
      contractHash: undefined,
      evidencePath: undefined,
      exclusion: {
        code: 'mcp-initialization-failed',
        rationale: 'The process closed during MCP initialization.',
        replacementIds: ['replacement-example'],
      },
    };

    expect(BenchServerSchema.parse(excluded)).toEqual(excluded);
    expect(() => BenchServerSchema.parse({ ...excluded, exclusion: undefined })).toThrow();
    expect(() => BenchServerSchema.parse({
      ...excluded,
      exclusion: { ...excluded.exclusion, replacementIds: [] },
    })).toThrow();
  });

  test('requires replacement records to describe their unverified candidate and backlinks', () => {
    const replacement = {
      ...verifiedServer,
      id: 'replacement-example',
      status: 'replacement',
      revision: 'unverified',
      license: 'UNVERIFIED',
      reproductionCommand: undefined,
      discoveredToolCount: undefined,
      contractHash: undefined,
      evidencePath: undefined,
      replacement: {
        registryName: 'io.example/server',
        verificationState: 'unverified',
        replaces: ['excluded-example'],
      },
    };

    expect(BenchServerSchema.parse(replacement)).toEqual(replacement);
    expect(() => BenchServerSchema.parse({ ...replacement, replacement: undefined })).toThrow();
  });

  test('requires scoped local profiles with category-appropriate profile kinds', () => {
    const scoped = {
      ...localMockTarget,
      profileScope: {
        kind: 'multi-step-flow',
        toolNames: ['customer_lookup', 'invoice_create'],
      },
    };

    expect(BenchServerSchema.parse(scoped)).toEqual(scoped);
    expect(() => BenchServerSchema.parse({ ...scoped, profileScope: undefined })).toThrow();
    expect(() => BenchServerSchema.parse({
      ...scoped,
      category: 'medium',
      profileScope: { ...scoped.profileScope, kind: 'multi-step-flow' },
    })).toThrow();
  });

  test('requires safe, independently prompted task metadata', () => {
    expect(() => BenchTaskSchema.parse({ ...task, assertions: [] })).toThrow();
    expect(() => BenchTaskSchema.parse({ ...task, safetyMode: 'dry-run', unexpected: true })).toThrow();
    expect(BenchTaskSchema.parse(task)).toEqual(task);
  });

  test('requires finite positive batch limits', () => {
    const budget = {
      schemaVersion: 1,
      id: 'calibration',
      maxRequests: 10,
      maxToolCalls: 20,
      maxWallClockMs: 30_000,
      maxResponseBytes: 1_000_000,
      maxCostUsd: 2.5,
    };

    expect(() => BatchBudgetSchema.parse({ ...budget, maxRequests: 0 })).toThrow();
    expect(BatchBudgetSchema.parse(budget)).toEqual(budget);
  });

  test('requires a versioned adjudication decision', () => {
    const adjudication = {
      schemaVersion: 1,
      id: 'local-contract-server-missing-description',
      serverId: verifiedServer.id,
      findingId: 'missing-description',
      decision: 'true-positive',
      rationale: 'The parameter is required but undocumented.',
      evidence: {
        type: 'emitted-finding',
        path: 'evidence/local-inspection.json',
        sha256: `sha256:${'1'.repeat(64)}`,
        findingId: 'missing-description',
      },
    };

    expect(() => AdjudicationSchema.parse({ ...adjudication, decision: 'unknown' })).toThrow();
    const { evidence: _evidence, ...withoutEvidence } = adjudication;
    expect(() => AdjudicationSchema.parse(withoutEvidence)).toThrow();
    expect(AdjudicationSchema.parse(adjudication)).toEqual(adjudication);
  });

  test('loads sorted JSON manifests and validates each server', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const candidate = {
        ...verifiedServer,
        status: 'candidate',
        reproductionCommand: undefined,
        discoveredToolCount: undefined,
        contractHash: undefined,
        evidencePath: undefined,
      };
      await writeFile(join(directory, 'servers.json'), JSON.stringify([candidate]), 'utf8');

      await expect(loadBenchCatalog(directory)).resolves.toEqual([candidate]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('strictly rejects unknown discovery-evidence fields', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const { manifest } = await writePublicEvidenceFixture(directory, { unexpected: true });
      await writeFile(join(directory, 'servers.json'), JSON.stringify([manifest]), 'utf8');

      await expect(loadBenchCatalog(directory)).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects contract drift between a manifest and its discovery evidence', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const { manifest } = await writePublicEvidenceFixture(directory, {
        contractHash: `sha256:${'b'.repeat(64)}`,
      });
      await writeFile(join(directory, 'servers.json'), JSON.stringify([manifest]), 'utf8');

      await expect(loadBenchCatalog(directory)).rejects.toThrow('contractHash');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects a public manifest whose repository source was swapped after discovery', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const { manifest } = await writePublicEvidenceFixture(directory);
      await writeFile(join(directory, 'servers.json'), JSON.stringify([{
        ...manifest,
        source: 'https://example.test/substituted-repository',
      }]), 'utf8');

      await expect(loadBenchCatalog(directory)).rejects.toThrow('source');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects a local manifest whose fixture source was swapped after discovery', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const { manifest } = await writeLocalEvidenceFixture(directory);
      await writeFile(join(directory, 'servers.json'), JSON.stringify([{
        ...manifest,
        source: 'https://local.invalid/substituted-fixture',
      }]), 'utf8');

      await expect(loadBenchCatalog(directory)).rejects.toThrow('source');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('loads an absolute catalogue with relative evidence assets independently of process CWD', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const { manifest, evidencePath } = await writePublicEvidenceFixture(directory);
      const evidence = JSON.parse(await readFile(evidencePath, 'utf8')) as {
        configPath: string;
        imageBuild: { dockerfilePath: string; packageLockPath: string };
      };
      evidence.configPath = 'assets/config.json';
      evidence.imageBuild = {
        dockerfilePath: 'assets/Dockerfile',
        packageLockPath: 'assets/package-lock.json',
      };
      await writeFile(evidencePath, JSON.stringify(evidence), 'utf8');
      await writeFile(join(directory, 'servers.json'), JSON.stringify([{
        ...manifest,
        evidencePath: 'assets/evidence.json',
      }]), 'utf8');

      await expect(loadBenchCatalog(resolve(directory))).resolves.toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects a discovery aggregate hash that does not match its tool hashes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const invalidHash = `sha256:${'b'.repeat(64)}`;
      const { manifest } = await writePublicEvidenceFixture(directory, { contractHash: invalidHash });
      await writeFile(join(directory, 'servers.json'), JSON.stringify([{ ...manifest, contractHash: invalidHash }]), 'utf8');

      await expect(loadBenchCatalog(directory)).rejects.toThrow('aggregate contract hash');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('rejects duplicate local target profiles across different manifest files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'acl-bench-catalog-'));
    try {
      const profileScope = { kind: 'multi-step-flow', toolNames: ['customer_lookup', 'invoice_create'] };
      await writeFile(join(directory, 'a.json'), JSON.stringify([{
        ...localMockTarget,
        profileScope,
        id: 'local-flow-a',
        evidencePath: join(directory, 'evidence.json'),
      }]), 'utf8');
      await writeFile(join(directory, 'b.json'), JSON.stringify([{
        ...localMockTarget,
        profileScope,
        id: 'local-flow-b',
        evidencePath: join(directory, 'evidence.json'),
      }]), 'utf8');

      await expect(loadBenchCatalog(directory)).rejects.toThrow('Duplicate local target profile');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('counts the required task distribution', () => {
    const tasks = [
      ...Array.from({ length: 100 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ];

    expect(validateTaskDistribution(tasks)).toEqual({
      simple: 100,
      disambiguation: 100,
      multistep: 50,
      riskError: 50,
    });
  });

  test.each([
    ['299 total tasks', [
      ...Array.from({ length: 99 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['301 total tasks', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['simple count', [
      ...Array.from({ length: 99 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 101 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['disambiguation count', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 99 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['multistep count', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 49 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 50 }, () => ({ category: 'risk-error' })),
    ]],
    ['risk-error count', [
      ...Array.from({ length: 101 }, () => ({ category: 'simple' })),
      ...Array.from({ length: 100 }, () => ({ category: 'disambiguation' })),
      ...Array.from({ length: 50 }, () => ({ category: 'multistep' })),
      ...Array.from({ length: 49 }, () => ({ category: 'risk-error' })),
    ]],
  ])('rejects an invalid contract-bench distribution with a clear error: %s', (_reason, tasks) => {
    expect(() => validateTaskDistribution(tasks)).toThrow('Expected exactly 300 tasks');
  });
});
