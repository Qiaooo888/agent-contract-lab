import { redactSensitiveData, type JsonValue } from '@acl/core';
import { connectServer } from '@acl/protocol-adapters';
import { loadServerConfig } from '../io.js';

/**
 * Connects only to negotiate MCP, list tools, and return capability evidence.
 * It never invokes a tool or any MCP Tasks method.
 */
export async function runProbe(configPath: string): Promise<0> {
  const loaded = await loadServerConfig(configPath);
  const adapter = await connectServer(loaded.config);
  try {
    const tools = await adapter.discoverTools();
    const output = redactSensitiveData({
      kind: 'acl-read-only-probe',
      operation: 'discovery-tools-list',
      negotiation: adapter.negotiation,
      tasksExtensionAdvertised: adapter.tasksExtensionAdvertised,
      tools,
    } as unknown as JsonValue, { sensitiveValues: loaded.secrets });
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    return 0;
  } finally {
    await adapter.close();
  }
}
