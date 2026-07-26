import { expect, test } from 'vitest';
import { hashContract } from '@acl/core';

test('hash is stable for semantically identical object key ordering', () => {
  expect(hashContract({ name: 'lookup', inputSchema: { b: 2, a: 1 } }))
    .toBe(hashContract({ inputSchema: { a: 1, b: 2 }, name: 'lookup' }));
});

test('hash changes when a contract value changes', () => {
  expect(hashContract({ name: 'lookup', inputSchema: { type: 'object' } }))
    .not.toBe(hashContract({ name: 'lookup', inputSchema: { type: 'string' } }));
});

test('hash uses locale-independent Unicode code-unit key ordering', () => {
  expect(hashContract({ Z: 1, a: 2 })).toBe('b19fcf144d639e7ba9a9d01385685d8aa19699bff9fa3e916f61935afabcd8e9');
});

test.each([
  { invalid: undefined },
  { invalid: () => undefined },
  { invalid: Symbol('invalid') },
  { invalid: Number.NaN },
  { invalid: Number.NEGATIVE_INFINITY },
  { invalid: 1n },
  { nested: { invalid: undefined } },
])('rejects non-JSON contract value %#', (value) => {
  expect(() => hashContract(value)).toThrow(/JSON-serializable/);
});
