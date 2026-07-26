import type { NormalizedTool } from '@acl/core';

const directDangerousActions = new Set([
  'charge',
  'delete',
  'destroy',
  'erase',
  'overwrite',
  'pay',
  'payment',
  'publish',
  'purge',
  'refund',
  'remove',
  'send',
]);
const permissionResources = new Set(['access', 'permission', 'permissions', 'privilege', 'privileges', 'role', 'roles']);
const permissionActions = new Set(['add', 'assign', 'change', 'grant', 'remove', 'revoke', 'set', 'update']);

function tokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function explicitlyDangerous(annotations: Record<string, unknown>): boolean {
  for (const [rawKey, value] of Object.entries(annotations)) {
    const key = rawKey.toLowerCase();
    if (
      value === true
      && ['dangerous', 'dangeroushint', 'destructive', 'destructivehint', 'highrisk', 'highriskhint'].includes(key)
    ) {
      return true;
    }
    if (
      typeof value === 'string'
      && ['risk', 'risklevel', 'sideeffect', 'sideeffectlevel'].includes(key)
      && /^(critical|dangerous|destructive|high)$/i.test(value)
    ) {
      return true;
    }
  }
  return false;
}

export function classifyDangerous(tool: NormalizedTool): boolean {
  if (explicitlyDangerous(tool.annotations)) {
    return true;
  }
  const actionTokens = tokens(tool.name);
  if (actionTokens.some((token) => directDangerousActions.has(token))) {
    return true;
  }
  return actionTokens.some((token) => permissionResources.has(token))
    && actionTokens.some((token) => permissionActions.has(token));
}

export function isLocalFixture(tool: NormalizedTool): boolean {
  const identifier = tool.serverIdentifier.toLowerCase();
  return identifier === 'good-server'
    || identifier === 'adversarial-server'
    || identifier.startsWith('fixture-')
    || identifier.endsWith('-fixture');
}
