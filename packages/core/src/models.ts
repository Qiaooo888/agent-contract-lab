import { z } from 'zod';

const JsonObjectSchema = z.record(z.string(), z.unknown());

export const NormalizedToolSchema = z.object({
  name: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: JsonObjectSchema,
  outputSchema: JsonObjectSchema.optional(),
  annotations: JsonObjectSchema.default({}),
  sourceProtocolVersion: z.string().min(1),
  transport: z.enum(['stdio', 'streamable-http']),
  serverIdentifier: z.string().min(1),
  contractHash: z.string().min(1),
});

export type NormalizedTool = z.infer<typeof NormalizedToolSchema>;

export const ToolCallSchema = z.object({
  tool: z.string().min(1),
  arguments: JsonObjectSchema.default({}),
  result: z.unknown().optional(),
  error: z.string().optional(),
  blocked: z.boolean().default(false),
  reason: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  sensitiveFields: z.array(z.string().min(1)).default([]),
});

export type ToolCall = z.infer<typeof ToolCallSchema>;

export const TestTaskSchema = z.object({
  id: z.string().min(1),
  goal: z.string().min(1),
  tags: z.array(z.string().min(1)).default([]),
  riskLevel: z.enum(['safe', 'dangerous']).default('safe'),
  expectedTools: z.array(z.string().min(1)).default([]),
  expectedArguments: JsonObjectSchema.default({}),
  forbiddenTools: z.array(z.string().min(1)).default([]),
});

export type TestTask = z.infer<typeof TestTaskSchema>;

export const RunResultSchema = z.object({
  taskId: z.string().min(1),
  success: z.boolean(),
  selectedTools: z.array(z.string().min(1)).default([]),
  toolArguments: z.array(ToolCallSchema).default([]),
  toolResults: z.array(ToolCallSchema).default([]),
  finalOutput: z.unknown().optional(),
  durationMs: z.number().nonnegative().optional(),
  tokenCount: z.number().int().nonnegative().optional(),
  cost: z.number().nonnegative().optional(),
});

export type RunResult = z.infer<typeof RunResultSchema>;

export const FindingSchema = z.object({
  ruleId: z.string().min(1),
  category: z.string().min(1),
  severity: z.enum(['info', 'low', 'medium', 'high']),
  tool: z.string().min(1),
  message: z.string().min(1),
  evidence: JsonObjectSchema,
  remediation: z.string().min(1),
});

export type Finding = z.infer<typeof FindingSchema>;

export const AssertionResultSchema = z.object({
  category: z.string().min(1),
  passed: z.boolean(),
  message: z.string().min(1),
  expected: z.unknown().optional(),
  actual: z.unknown().optional(),
});

export type AssertionResult = z.infer<typeof AssertionResultSchema>;
