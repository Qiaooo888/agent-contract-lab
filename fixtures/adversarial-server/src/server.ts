import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { runFixtureCli, startHttpsFixture } from '@acl/fixture-runtime';

export const startAdversarialHttpsFixture = () => startHttpsFixture('adversarial');

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runFixtureCli('adversarial');
}
