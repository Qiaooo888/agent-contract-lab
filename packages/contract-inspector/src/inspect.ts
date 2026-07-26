import type { Finding, NormalizedTool } from '@acl/core';
import { allRules } from './rules.js';

export function inspectContract(tools: NormalizedTool[]): Finding[] {
  return allRules.flatMap((rule) => rule.inspect(tools));
}
