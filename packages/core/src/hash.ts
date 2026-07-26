import { createHash } from 'node:crypto';
import { assertJsonSerializable, type JsonValue } from './models.js';

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function stableJson(value: JsonValue): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number') {
    return Object.is(value, -0) ? '-0' : JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }

  return `{${Object.keys(value)
    .sort(compareCodeUnits)
    .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
    .join(',')}}`;
}

/** Returns a SHA-256 fingerprint for a JSON value with canonical object-key ordering. */
export function stableHash(value: JsonValue): string {
  assertJsonSerializable(value);
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

/** @deprecated Use stableHash for generic JSON fingerprints. */
export function hashContract(tool: unknown): string {
  assertJsonSerializable(tool);
  return stableHash(tool);
}
