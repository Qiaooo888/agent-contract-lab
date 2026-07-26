import { defineWorkspace } from 'vitest/config';

export default defineWorkspace([
  {
    test: {
      include: ['tests/**/*.test.ts'],
    },
  },
]);
