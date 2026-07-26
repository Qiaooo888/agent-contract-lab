import { inspectContract } from '@acl/contract-inspector';
import { discoverTools } from '@acl/protocol-adapters';
import { loadServerConfig } from '../io.js';

export async function runInspect(configPath: string): Promise<number> {
  const loaded = await loadServerConfig(configPath);
  const discovery = await discoverTools(loaded.config);
  try {
    process.stdout.write(`${JSON.stringify(inspectContract(discovery.tools), null, 2)}\n`);
  } finally {
    await discovery.close();
  }
  return 0;
}
