import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';

const SchemaVersion = z.literal(1);
const ServerCategorySchema = z.enum(['readonly', 'medium', 'complex']);
const SafetyModeSchema = z.enum(['dry-run', 'mock', 'sandbox']);
const ServerOriginSchema = z.enum(['public', 'local-mock']);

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
}).superRefine((server, context) => {
  const isLocalSource = new URL(server.source).hostname === 'local.invalid';
  if (server.origin === 'local-mock') {
    if (server.targetProfile === undefined) {
      context.addIssue({ code: 'custom', path: ['targetProfile'], message: 'Local mock targets require targetProfile' });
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
    if (isLocalSource) {
      context.addIssue({ code: 'custom', path: ['source'], message: 'Public servers cannot use the reserved local.invalid source' });
    }
  }

  if (server.status !== 'verified') return;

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

export const AdjudicationSchema = z.strictObject({
  schemaVersion: SchemaVersion,
  id: z.string().regex(/^[a-z0-9-]+$/),
  serverId: z.string().regex(/^[a-z0-9-]+$/),
  findingId: z.string().min(1),
  decision: z.enum(['true-positive', 'false-positive', 'false-negative']),
  rationale: z.string().trim().min(1),
});

export type BenchServer = z.output<typeof BenchServerSchema>;
export type BenchTask = z.output<typeof BenchTaskSchema>;
export type BatchBudget = z.output<typeof BatchBudgetSchema>;
export type Adjudication = z.output<typeof AdjudicationSchema>;

/** Loads every sorted JSON manifest in a catalog directory and rejects duplicate server IDs. */
export async function loadBenchCatalog(directory: string): Promise<BenchServer[]> {
  const catalogDirectory = resolve(directory);
  const entries = await readdir(catalogDirectory, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => join(catalogDirectory, entry.name))
    .sort();
  const servers: BenchServer[] = [];
  const seen = new Set<string>();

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
      servers.push(server);
    }
  }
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
