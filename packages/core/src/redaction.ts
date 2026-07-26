import type { JsonValue } from './models.js';

const REDACTED = '[REDACTED]';

export interface SensitiveDataOptions {
  sensitiveFields?: Iterable<string>;
  sensitiveValues?: Iterable<string>;
}

function collectStrings(value: JsonValue, collected: Set<string>): void {
  if (typeof value === 'string') {
    if (value.length > 0) collected.add(value);
    const bearer = /^Bearer\s+(.+)$/i.exec(value)?.[1];
    if (bearer) collected.add(bearer);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, collected);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, collected);
  }
}

function collectMarkedValues(
  value: JsonValue,
  fields: ReadonlySet<string>,
  collected: Set<string>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectMarkedValues(item, fields, collected);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (fields.has(key)) collectStrings(item, collected);
    collectMarkedValues(item, fields, collected);
  }
}

function redact(
  value: JsonValue,
  fields: ReadonlySet<string>,
  secrets: readonly string[],
): JsonValue {
  if (typeof value === 'string') {
    return secrets.reduce(
      (current, secret) => current.replaceAll(secret, REDACTED),
      value,
    );
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, fields, secrets));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      fields.has(key) ? REDACTED : redact(item, fields, secrets),
    ]));
  }
  return value;
}

/** Recursively removes configured values and values carried by marked fields from JSON data. */
export function redactSensitiveData<T extends JsonValue>(
  value: T,
  options: SensitiveDataOptions = {},
): T {
  const fields = new Set(options.sensitiveFields ?? []);
  const secrets = new Set(
    [...(options.sensitiveValues ?? [])].filter((secret) => secret.length > 0),
  );
  collectMarkedValues(value, fields, secrets);
  const orderedSecrets = [...secrets].sort((left, right) => right.length - left.length);
  return redact(value, fields, orderedSecrets) as T;
}
