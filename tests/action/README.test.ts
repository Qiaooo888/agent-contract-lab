import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';

describe('Agent Contract Lab Action documentation', () => {
  test('documents the security and release operating contract', async () => {
    const readme = await readFile('.github/actions/agent-contract-lab/README.md', 'utf8');

    expect(readme).toContain('least privilege');
    expect(readme).toContain('fork');
    expect(readme).toContain('static-only');
    expect(readme).toContain('require-confirmation');
    expect(readme).toContain('production');
    expect(readme).toContain('release tag');
    expect(readme).toContain('commit SHA');
    expect(readme.toLowerCase()).toContain('inspection findings');
    expect(readme).toContain('real paths');
    expect(readme).toContain('symbolic links');
    expect(readme).toContain('comparison deltas');
    expect(readme).toContain("persist-credentials: 'false'");
  });

  test('root documentation links to Action usage and calls out redacted artifacts', async () => {
    const readme = await readFile('README.md', 'utf8');

    expect(readme).toContain('.github/actions/agent-contract-lab/README.md');
    expect(readme).toContain('redacted artifact');
  });
});
