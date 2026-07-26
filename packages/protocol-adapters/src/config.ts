import { z } from 'zod';

export const StdioServerConfigSchema = z.strictObject({
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  cwd: z.string().optional(),
});

export const StreamableHttpServerConfigSchema = z.strictObject({
  transport: z.literal('streamable-http'),
  url: z.string().url().refine(
    (url) => new URL(url).protocol === 'https:',
    'HTTPS is required for Streamable HTTP',
  ),
  headers: z.record(z.string(), z.string()).default({}),
});

export const ServerConfigSchema = z.discriminatedUnion('transport', [
  StdioServerConfigSchema,
  StreamableHttpServerConfigSchema,
]);

export type ServerConfig = z.input<typeof ServerConfigSchema>;
export type StdioServerConfig = z.output<typeof StdioServerConfigSchema>;
export type StreamableHttpServerConfig = z.output<typeof StreamableHttpServerConfigSchema>;
