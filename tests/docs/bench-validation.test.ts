import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';

const documentPaths = ['README.md', 'ROADMAP.md', 'BENCH_VALIDATION.md'] as const;

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

function currentStatusSection(path: (typeof documentPaths)[number], contents: string): string {
  const markers = {
    'README.md': ['## MCP Contract Bench evidence', '## Prerequisites'],
    'ROADMAP.md': ['## Delivered local benchmark foundation', '## Deferred validation'],
    'BENCH_VALIDATION.md': ['## Acceptance status', '## Verified target inventory'],
  } as const;
  const [startMarker, endMarker] = markers[path];
  const start = contents.indexOf(startMarker);
  const end = contents.indexOf(endMarker, start + startMarker.length);

  expect(start, `${path} current-status section start`).toBeGreaterThanOrEqual(0);
  expect(end, `${path} current-status section end`).toBeGreaterThan(start);
  return normalizeWhitespace(contents.slice(start, end));
}

function affirmativeClaims(contents: string): string {
  return contents
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !/\b(?:no|not|never|without|cannot|before|until|requires?|needs?|deferred|goal)\b/i.test(sentence))
    .join(' ');
}

describe('Contract Bench documentation', () => {
  test('states the canonical 11-public/19-local composition in every status document', async () => {
    const documents = await Promise.all(documentPaths.map(async (path) => [path, await readFile(path, 'utf8')] as const));

    for (const [path, contents] of documents) {
      expect(normalizeWhitespace(contents), path).toContain(
        '11 verified public servers plus 19 declared local mock/sandbox targets',
      );
    }
  });

  test('discloses the bounded stopped calibration and incomplete evaluation evidence where each document reports current status', async () => {
    const expectedDisclosures = {
      'README.md': ['aggregate report remains incomplete', 'one bounded remote calibration request completed before the wall-clock cap'],
      'ROADMAP.md': ['acceptance report is intentionally incomplete', 'one bounded remote calibration request completed before the wall-clock cap'],
      'BENCH_VALIDATION.md': [
        'local report remains **incomplete**',
        'one remote calibration request completed before the wall-clock cap',
        'no completed model evaluation',
      ],
    } as const;

    for (const path of documentPaths) {
      const contents = normalizeWhitespace(await readFile(path, 'utf8'));
      for (const disclosure of expectedDisclosures[path]) {
        expect(contents, `${path}: ${disclosure}`).toContain(disclosure);
      }
    }
  });

  test('does not make equivalent public-server or completed-model overclaims in current-status sections', async () => {
    const overclaims = [
      /\ball (?:of )?(?:the )?30 (?:verified )?targets (?:are|were) public\b/i,
      /\b(?:the )?30 targets (?:are|were|have been) (?:all )?public\b/i,
      /\b30 (?:verified )?public (?:MCP )?servers?\b/i,
      /\b(?:completed|validated|successful) (?:remote[- ]model|model) (?:evaluation|run|batch)\b/i,
      /\b(?:remote[- ]model|model) (?:evaluation|run|batch) (?:is|was|has been) (?:complete|completed|validated)\b/i,
      /\bwe (?:completed|validated|ran) (?:the )?(?:remote[- ]model|model) (?:evaluation|run|batch)\b/i,
    ];

    for (const path of documentPaths) {
      const contents = await readFile(path, 'utf8');
      const status = currentStatusSection(path, contents);
      const claims = affirmativeClaims(status);

      for (const overclaim of overclaims) {
        expect(claims, `${path}: ${overclaim}`).not.toMatch(overclaim);
      }
    }
  });
});
