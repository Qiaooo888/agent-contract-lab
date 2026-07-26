import { createHash } from 'node:crypto';

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortObjectKeys);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nestedValue]) => [key, sortObjectKeys(nestedValue)]),
    );
  }

  return value;
}

function stableJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) {
    throw new TypeError('Contract value must be JSON-serializable');
  }

  return JSON.stringify(sortObjectKeys(JSON.parse(json)));
}

export function hashContract(tool: unknown): string {
  return createHash('sha256').update(stableJson(tool)).digest('hex');
}
