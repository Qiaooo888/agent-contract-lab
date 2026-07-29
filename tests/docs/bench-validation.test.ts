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

  test('discloses the completed bounded model evidence where each document reports current status', async () => {
    const expectedDisclosures = {
      'README.md': ['evaluation-a scored 9/10', 'evaluation-b scored 10/10', 'no regressed scenario'],
      'ROADMAP.md': ['evaluation-a scored 9/10', 'evaluation-b scored 10/10', 'no scenario regressed'],
      'BENCH_VALIDATION.md': [
        'controlled model report is **complete** for its bounded scope',
        'evaluation-a scored 9/10',
        'evaluation-b scored 10/10',
        'no regressed scenario',
      ],
    } as const;

    for (const path of documentPaths) {
      const contents = normalizeWhitespace(await readFile(path, 'utf8'));
      for (const disclosure of expectedDisclosures[path]) {
        expect(contents, `${path}: ${disclosure}`).toContain(disclosure);
      }
    }
  });

  test('defines the unrun held-out evaluation boundary without a score or completion claim', async () => {
    const [readme, roadmap, validation] = await Promise.all([
      readFile('README.md', 'utf8'),
      readFile('ROADMAP.md', 'utf8'),
      readFile('BENCH_VALIDATION.md', 'utf8'),
    ]);

    expect(normalizeWhitespace(readme)).toContain('heldout-a');
    expect(normalizeWhitespace(readme)).toContain('heldout-b');
    expect(normalizeWhitespace(readme)).toContain('public manifest');
    expect(normalizeWhitespace(readme)).toContain('untracked private runner manifest');
    expect(normalizeWhitespace(roadmap)).toContain('30 local mock/sandbox tasks');
    expect(normalizeWhitespace(roadmap)).toContain('decision-only');
    expect(normalizeWhitespace(roadmap)).toContain('no mcp tool calls');
    expect(normalizeWhitespace(validation)).toContain('separate operator authorization');
    expect(affirmativeClaims(currentStatusSection('BENCH_VALIDATION.md', validation)))
      .not.toMatch(/held-out.*(?:complete|completed|score)/i);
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
