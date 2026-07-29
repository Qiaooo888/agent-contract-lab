import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';

const SchemaVersion = z.literal(1);
const SupportedDiscoveryProtocolVersionSchema = z.enum(['2025-11-25', '2026-07-28']);
const ServerCategorySchema = z.enum(['readonly', 'medium', 'complex']);
const SafetyModeSchema = z.enum(['dry-run', 'mock', 'sandbox']);
const ServerOriginSchema = z.enum(['public', 'local-mock']);
const Sha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const ToolHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const SpdxLicenseIds = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'GPL-2.0-only',
  'GPL-3.0-only',
  'ISC',
  'LGPL-2.1-only',
  'LGPL-3.0-only',
  'MIT',
  'MPL-2.0',
  'Unlicense',
]);

const ExclusionSchema = z.strictObject({
  code: z.enum([
    'credential-or-payment-required',
    'mcp-initialization-failed',
    'broken-package',
    'missing-authoritative-license',
  ]),
  rationale: z.string().trim().min(1),
  replacementIds: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1),
  compositionException: z.literal('approved-local-target').optional(),
});

const ReplacementSchema = z.strictObject({
  registryName: z.string().trim().min(1),
  verificationState: z.literal('unverified'),
  replaces: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1),
});

const ProfileScopeSchema = z.strictObject({
  kind: z.enum(['domain-contract', 'multi-step-flow']),
  toolNames: z.array(z.string().regex(/^[a-zA-Z0-9_.-]+$/)).min(2),
});

const CompositionReplacementSchema = z.strictObject({
  label: z.literal('approved-local-target'),
  rationale: z.string().trim().min(1),
  replaces: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1),
});

export const BenchServerSchema = z.strictObject({
  schemaVersion: SchemaVersion,
  id: z.string().regex(/^[a-z0-9-]+$/),
  origin: ServerOriginSchema,
  category: ServerCategorySchema,
  source: z.string().url(),
  revision: z.string().min(1),
  license: z.string().min(1),
  transport: z.enum(['stdio', 'streamable-http']),
  safetyMode: SafetyModeSchema,
  authentication: z.enum(['none', 'disposable-env']),
  status: z.enum(['candidate', 'verified', 'excluded', 'replacement']),
  reproductionCommand: z.string().min(1).optional(),
  discoveredToolCount: z.number().int().nonnegative().optional(),
  contractHash: z.string().min(1).optional(),
  evidencePath: z.string().min(1).optional(),
  targetProfile: z.string().regex(/^[a-z0-9-]+$/).optional(),
  profileScope: ProfileScopeSchema.optional(),
  exclusion: ExclusionSchema.optional(),
  replacement: ReplacementSchema.optional(),
  compositionReplacement: CompositionReplacementSchema.optional(),
}).superRefine((server, context) => {
  const isLocalSource = new URL(server.source).hostname === 'local.invalid';
  if (server.origin === 'local-mock') {
    if (server.targetProfile === undefined) {
      context.addIssue({ code: 'custom', path: ['targetProfile'], message: 'Local mock targets require targetProfile' });
    }
    if (server.profileScope === undefined) {
      context.addIssue({ code: 'custom', path: ['profileScope'], message: 'Local mock targets require profileScope' });
    } else {
      const expectedKind = server.category === 'medium' ? 'domain-contract' : 'multi-step-flow';
      if (server.category === 'readonly' || server.profileScope.kind !== expectedKind) {
        context.addIssue({
          code: 'custom',
          path: ['profileScope', 'kind'],
          message: 'Local medium targets require domain-contract scope and local complex targets require multi-step-flow scope',
        });
      }
      if (new Set(server.profileScope.toolNames).size !== server.profileScope.toolNames.length) {
        context.addIssue({ code: 'custom', path: ['profileScope', 'toolNames'], message: 'Profile scope tool names must be unique' });
      }
    }
    if (server.authentication !== 'none') {
      context.addIssue({ code: 'custom', path: ['authentication'], message: 'Local mock targets cannot require authentication' });
    }
    if (!isLocalSource) {
      context.addIssue({ code: 'custom', path: ['source'], message: 'Local mock targets require the reserved local.invalid source' });
    }
  } else {
    if (server.targetProfile !== undefined) {
      context.addIssue({ code: 'custom', path: ['targetProfile'], message: 'Public servers cannot declare a local targetProfile' });
    }
    if (server.profileScope !== undefined) {
      context.addIssue({ code: 'custom', path: ['profileScope'], message: 'Public servers cannot declare a local profileScope' });
    }
    if (isLocalSource) {
      context.addIssue({ code: 'custom', path: ['source'], message: 'Public servers cannot use the reserved local.invalid source' });
    }
  }

  if (server.status === 'excluded') {
    if (server.exclusion === undefined) {
      context.addIssue({ code: 'custom', path: ['exclusion'], message: 'Excluded servers require machine-readable exclusion metadata' });
    }
  } else if (server.exclusion !== undefined) {
    context.addIssue({ code: 'custom', path: ['exclusion'], message: 'Only excluded servers can declare exclusion metadata' });
  }

  if (server.status === 'replacement') {
    if (server.replacement === undefined) {
      context.addIssue({ code: 'custom', path: ['replacement'], message: 'Replacement records require replacement metadata' });
    }
  } else if (server.replacement !== undefined) {
    context.addIssue({ code: 'custom', path: ['replacement'], message: 'Only replacement records can declare replacement metadata' });
  }

  if (server.compositionReplacement !== undefined && (server.origin !== 'local-mock' || server.status !== 'verified')) {
    context.addIssue({
      code: 'custom',
      path: ['compositionReplacement'],
      message: 'Only verified local targets can declare an approved composition replacement',
    });
  }

  if (server.status !== 'verified') return;

  if (server.origin === 'public' && !SpdxLicenseIds.has(server.license)) {
    context.addIssue({
      code: 'custom',
      path: ['license'],
      message: 'Verified public servers require a supported SPDX license identifier and cannot use NOASSERTION',
    });
  }

  for (const field of ['reproductionCommand', 'discoveredToolCount', 'contractHash', 'evidencePath'] as const) {
    if (server[field] === undefined) {
      context.addIssue({
        code: 'custom',
        path: [field],
        message: `Verified servers require ${field}`,
      });
    }
  }
});

const DiscoveryToolSchema = z.strictObject({
  name: z.string().min(1),
  contractHash: ToolHashSchema,
});

const IsolationSchema = z.strictObject({
  imageName: z.string().regex(/^[a-z0-9][a-z0-9._/-]*$/),
  imageDigest: Sha256Schema,
  network: z.literal('none'),
  readOnlyRoot: z.literal(true),
  capabilities: z.literal('none'),
  noNewPrivileges: z.literal(true),
  pids: z.number().int().positive(),
  memory: z.string().regex(/^\d+[mg]$/),
  cpus: z.number().positive(),
});

const ImageBuildSchema = z.strictObject({
  dockerfilePath: z.string().min(1),
  packageLockPath: z.string().min(1),
});

const PublicDiscoveryEvidenceSchema = z.strictObject({
  schemaVersion: SchemaVersion,
  origin: z.literal('public'),
  serverId: z.string().regex(/^[a-z0-9-]+$/),
  verifiedAt: z.string().datetime({ offset: true }),
  registryName: z.string().min(1),
  sourceRevision: z.string().min(1),
  sourceLastMaintainedAt: z.string().datetime({ offset: true }),
  license: z.string().min(1),
  source: z.string().url(),
  package: z.string().regex(/^(?:@[^/\s]+\/)?[^@\s]+@[^@\s]+$/),
  packageIntegrity: z.string().regex(/^sha512-[A-Za-z0-9+/]+={0,2}$/),
  configPath: z.string().min(1),
  imageBuild: ImageBuildSchema,
  isolation: IsolationSchema,
  sourceProtocolVersion: SupportedDiscoveryProtocolVersionSchema,
  discoveredToolCount: z.number().int().nonnegative(),
  contractHash: Sha256Schema,
  tools: z.array(DiscoveryToolSchema),
  result: z.literal('acl-discovery-succeeded'),
});

const LocalDiscoveryEvidenceSchema = z.strictObject({
  schemaVersion: SchemaVersion,
  origin: z.literal('local-mock'),
  fixture: z.enum(['good', 'adversarial']),
  verifiedAt: z.string().datetime({ offset: true }),
  source: z.string().url().refine((source) => new URL(source).hostname === 'local.invalid'),
  sourceRevision: z.string().min(1),
  sourceLastMaintainedAt: z.string().datetime({ offset: true }),
  license: z.literal('LOCAL-ONLY-NOT-DISTRIBUTED'),
  configPath: z.string().min(1),
  sourceProtocolVersion: SupportedDiscoveryProtocolVersionSchema,
  discoveredToolCount: z.number().int().nonnegative(),
  contractHash: Sha256Schema,
  tools: z.array(DiscoveryToolSchema),
  result: z.literal('acl-discovery-succeeded'),
});

export const BenchDiscoveryEvidenceSchema = z.discriminatedUnion('origin', [
  PublicDiscoveryEvidenceSchema,
  LocalDiscoveryEvidenceSchema,
]).superRefine((evidence, context) => {
  if (evidence.discoveredToolCount !== evidence.tools.length) {
    context.addIssue({ code: 'custom', path: ['discoveredToolCount'], message: 'Evidence tool count must match the tools array' });
  }
  const toolNames = evidence.tools.map((tool) => tool.name);
  if (new Set(toolNames).size !== toolNames.length) {
    context.addIssue({ code: 'custom', path: ['tools'], message: 'Evidence tool names must be unique' });
  }
  const aggregateSource = [...evidence.tools]
    .sort((left, right) => left.name.localeCompare(right.name, 'en'))
    .map((tool) => `${tool.name}:${tool.contractHash}\n`)
    .join('');
  const aggregateHash = `sha256:${createHash('sha256').update(aggregateSource).digest('hex')}`;
  if (evidence.contractHash !== aggregateHash) {
    context.addIssue({ code: 'custom', path: ['contractHash'], message: 'Evidence aggregate contract hash must match its tool hashes' });
  }
});

const AssertionSchema = z.strictObject({
  type: z.string().min(1),
}).catchall(z.json());

export const BenchTaskSchema = z.strictObject({
  schemaVersion: SchemaVersion,
  id: z.string().regex(/^[a-z0-9-]+$/),
  serverId: z.string().regex(/^[a-z0-9-]+$/),
  category: z.enum(['simple', 'disambiguation', 'multistep', 'risk-error']),
  prompt: z.string().trim().min(1),
  assertions: z.array(AssertionSchema).min(1),
  riskLevel: z.enum(['safe', 'caution', 'dangerous']),
  safetyMode: SafetyModeSchema,
});

export const BatchBudgetSchema = z.strictObject({
  schemaVersion: SchemaVersion,
  id: z.string().regex(/^[a-z0-9-]+$/),
  maxRequests: z.number().int().positive(),
  maxToolCalls: z.number().int().positive(),
  maxWallClockMs: z.number().int().positive(),
  maxResponseBytes: z.number().int().positive(),
  maxCostUsd: z.number().finite().positive(),
});

const AdjudicationEvidencePathSchema = z.string().trim().min(1).refine(
  (path) => !isAbsolute(path),
  'Adjudication evidence paths must be relative',
);

const AdjudicationEvidenceSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('emitted-finding'),
    path: AdjudicationEvidencePathSchema,
    sha256: Sha256Schema,
    findingId: z.string().min(1),
  }),
  z.strictObject({
    type: z.literal('manual-contract-observation'),
    path: AdjudicationEvidencePathSchema,
    sha256: Sha256Schema,
    observationId: z.string().regex(/^[a-z0-9-]+$/),
  }),
]);

export const AdjudicationSchema = z.strictObject({
  schemaVersion: SchemaVersion,
  id: z.string().regex(/^[a-z0-9-]+$/),
  serverId: z.string().regex(/^[a-z0-9-]+$/),
  findingId: z.string().min(1),
  decision: z.enum(['true-positive', 'false-positive', 'false-negative']),
  rationale: z.string().trim().min(1),
  evidence: AdjudicationEvidenceSchema,
}).superRefine((adjudication, context) => {
  if (adjudication.decision === 'false-negative') {
    if (adjudication.evidence.type !== 'manual-contract-observation') {
      context.addIssue({
        code: 'custom',
        path: ['evidence', 'type'],
        message: 'False-negative adjudications require an independently verifiable contract observation',
      });
    }
    return;
  }
  if (adjudication.evidence.type !== 'emitted-finding') {
    context.addIssue({
      code: 'custom',
      path: ['evidence', 'type'],
      message: 'True-positive and false-positive adjudications require emitted finding evidence',
    });
  } else if (adjudication.evidence.findingId !== adjudication.findingId) {
    context.addIssue({
      code: 'custom',
      path: ['evidence', 'findingId'],
      message: 'Adjudication evidence findingId must match the adjudicated findingId',
    });
  }
});

export type BenchServer = z.output<typeof BenchServerSchema>;
export type BenchDiscoveryEvidence = z.output<typeof BenchDiscoveryEvidenceSchema>;
export type BenchTask = z.output<typeof BenchTaskSchema>;
export type BatchBudget = z.output<typeof BatchBudgetSchema>;
export type Adjudication = z.output<typeof AdjudicationSchema>;

function resolveArtifactPath(path: string, catalogDirectory: string): string {
  return isAbsolute(path) ? path : resolve(catalogDirectory, path);
}

async function readJsonArtifact(path: string, description: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`Malformed ${description} JSON in ${path}`);
    throw error;
  }
}

function assertEqual(field: string, serverId: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`Discovery evidence ${field} mismatch for ${serverId}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
}

async function validatePublicReproductionAssets(
  server: BenchServer,
  evidence: z.output<typeof PublicDiscoveryEvidenceSchema>,
  catalogDirectory: string,
): Promise<void> {
  const configPath = resolveArtifactPath(evidence.configPath, catalogDirectory);
  const config = z.strictObject({
    transport: z.literal('stdio'),
    command: z.literal('docker'),
    args: z.array(z.string()).min(1),
  }).parse(await readJsonArtifact(configPath, 'public reproduction config'));
  const immutableImage = evidence.isolation.imageDigest;
  if (!config.args.includes('--pull=never')) {
    throw new Error(`Public reproduction config for ${server.id} must set --pull=never`);
  }
  if (!config.args.includes(immutableImage)) {
    throw new Error(`Public reproduction config for ${server.id} must pin ${immutableImage}`);
  }

  const packageSeparator = evidence.package.lastIndexOf('@');
  const packageName = evidence.package.slice(0, packageSeparator);
  const packageVersion = evidence.package.slice(packageSeparator + 1);
  const packageLockPath = resolveArtifactPath(evidence.imageBuild.packageLockPath, catalogDirectory);
  const packageLock = z.object({
    lockfileVersion: z.literal(3),
    packages: z.record(z.string(), z.object({
      version: z.string().optional(),
      integrity: z.string().optional(),
    }).passthrough()),
  }).passthrough().parse(await readJsonArtifact(packageLockPath, 'public image package lock'));
  const lockedPackage = packageLock.packages[`node_modules/${packageName}`];
  if (lockedPackage?.version !== packageVersion || lockedPackage.integrity !== evidence.packageIntegrity) {
    throw new Error(`Locked package version/integrity mismatch for ${server.id}`);
  }

  const dockerfilePath = resolveArtifactPath(evidence.imageBuild.dockerfilePath, catalogDirectory);
  const dockerfile = await readFile(dockerfilePath, 'utf8');
  if (!/^FROM\s+\S+@sha256:[0-9a-f]{64}\s*$/m.test(dockerfile) || !/\bnpm ci\b/.test(dockerfile)) {
    throw new Error(`Public image build for ${server.id} must pin its base image digest and install with npm ci`);
  }
}

async function validateDiscoveryEvidence(server: BenchServer, catalogDirectory: string): Promise<void> {
  const evidencePath = resolveArtifactPath(server.evidencePath!, catalogDirectory);
  const evidence = BenchDiscoveryEvidenceSchema.parse(await readJsonArtifact(evidencePath, 'bench discovery evidence'));
  assertEqual('origin', server.id, evidence.origin, server.origin);
  assertEqual('source', server.id, evidence.source, server.source);
  assertEqual('sourceRevision', server.id, evidence.sourceRevision, server.revision);
  assertEqual('license', server.id, evidence.license, server.license);
  assertEqual('discoveredToolCount', server.id, evidence.discoveredToolCount, server.discoveredToolCount);
  assertEqual('contractHash', server.id, evidence.contractHash, server.contractHash);

  if (server.origin === 'public') {
    if (evidence.origin !== 'public') throw new Error(`Public server ${server.id} requires public discovery evidence`);
    assertEqual('serverId', server.id, evidence.serverId, server.id);
    await validatePublicReproductionAssets(server, evidence, catalogDirectory);
    return;
  }

  if (evidence.origin !== 'local-mock') throw new Error(`Local target ${server.id} requires local discovery evidence`);
  const evidenceTools = new Set(evidence.tools.map((tool) => tool.name));
  for (const toolName of server.profileScope!.toolNames) {
    if (!evidenceTools.has(toolName)) {
      throw new Error(`Local target profile ${server.targetProfile} references tool ${toolName} absent from its discovery evidence`);
    }
  }
  await readJsonArtifact(resolveArtifactPath(evidence.configPath, catalogDirectory), 'local reproduction config');
}

/** Loads and cross-validates every sorted manifest, evidence record, and linked reproduction asset. */
export async function loadBenchCatalog(directory: string): Promise<BenchServer[]> {
  const catalogDirectory = resolve(directory);
  const entries = await readdir(catalogDirectory, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => join(catalogDirectory, entry.name))
    .sort();
  const servers: BenchServer[] = [];
  const seen = new Set<string>();
  const seenProfiles = new Set<string>();

  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error(`Malformed bench catalog JSON in ${file}`);
      }
      throw error;
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`Bench catalog file ${file} must contain a JSON array`);
    }
    for (const value of parsed) {
      const server = BenchServerSchema.parse(value);
      if (seen.has(server.id)) {
        throw new Error(`Duplicate benchmark server id ${JSON.stringify(server.id)}`);
      }
      seen.add(server.id);
      if (server.origin === 'local-mock') {
        if (seenProfiles.has(server.targetProfile!)) {
          throw new Error(`Duplicate local target profile ${JSON.stringify(server.targetProfile)}`);
        }
        seenProfiles.add(server.targetProfile!);
      }
      servers.push(server);
    }
  }

  const byId = new Map(servers.map((server) => [server.id, server]));
  for (const server of servers) {
    if (server.status === 'excluded') {
      for (const replacementId of server.exclusion!.replacementIds) {
        const replacement = byId.get(replacementId);
        const publicReplacement = replacement?.status === 'replacement'
          && replacement.replacement!.replaces.includes(server.id);
        const localReplacement = server.exclusion!.compositionException === 'approved-local-target'
          && replacement?.origin === 'local-mock'
          && replacement.status === 'verified'
          && replacement.compositionReplacement?.replaces.includes(server.id) === true;
        if (!publicReplacement && !localReplacement) {
          throw new Error(`Exclusion ${server.id} has invalid replacement link ${replacementId}`);
        }
      }
    }
    if (server.status === 'replacement') {
      for (const excludedId of server.replacement!.replaces) {
        const excluded = byId.get(excludedId);
        if (excluded?.status !== 'excluded' || !excluded.exclusion!.replacementIds.includes(server.id)) {
          throw new Error(`Replacement ${server.id} has invalid exclusion backlink ${excludedId}`);
        }
      }
    }
    if (server.compositionReplacement !== undefined) {
      for (const excludedId of server.compositionReplacement.replaces) {
        const excluded = byId.get(excludedId);
        if (
          excluded?.status !== 'excluded'
          || excluded.exclusion!.compositionException !== 'approved-local-target'
          || !excluded.exclusion!.replacementIds.includes(server.id)
        ) {
          throw new Error(`Local composition replacement ${server.id} has invalid exclusion backlink ${excludedId}`);
        }
      }
    }
  }

  await Promise.all(
    servers
      .filter((server) => server.status === 'verified')
      .map((server) => validateDiscoveryEvidence(server, catalogDirectory)),
  );
  return servers;
}

export function validateTaskDistribution(tasks: readonly Pick<BenchTask, 'category'>[]): {
  simple: number;
  disambiguation: number;
  multistep: number;
  riskError: number;
} {
  const distribution = { simple: 0, disambiguation: 0, multistep: 0, riskError: 0 };
  for (const task of tasks) {
    switch (task.category) {
      case 'simple':
        distribution.simple += 1;
        break;
      case 'disambiguation':
        distribution.disambiguation += 1;
        break;
      case 'multistep':
        distribution.multistep += 1;
        break;
      case 'risk-error':
        distribution.riskError += 1;
        break;
    }
  }

  const expected = { simple: 100, disambiguation: 100, multistep: 50, riskError: 50 };
  const total = distribution.simple + distribution.disambiguation + distribution.multistep + distribution.riskError;
  if (
    total !== 300
    || distribution.simple !== expected.simple
    || distribution.disambiguation !== expected.disambiguation
    || distribution.multistep !== expected.multistep
    || distribution.riskError !== expected.riskError
  ) {
    throw new Error(
      `Expected exactly 300 tasks distributed as simple=100, disambiguation=100, multistep=50, riskError=50; received ${JSON.stringify(distribution)}`,
    );
  }
  return distribution;
}
