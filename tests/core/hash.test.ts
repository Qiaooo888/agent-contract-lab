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
