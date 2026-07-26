# Task 6 report: regression comparison and reports

## Delivered

- Added `@acl/regression` with task-state classification, aggregate deltas, configurable threshold breaches, and compare exit codes.
- Added `@acl/report` with JSON and GitHub-PR Markdown rendering, recursive sensitive-field redaction, top findings, and failed-task reproduction evidence.
- Added red-green tests for regression thresholds/deltas, report snapshots, recursive redaction, and comparison reproduction details.
- Review fix round 1: redaction now gathers every marked field before redacting the complete serialized run; comparisons now flag missing current tasks, use current-only instability, evaluation-aware accuracy deltas, and fixed-decimal cost comparisons; Markdown escapes injected identifiers.
- Review fix round 2: comparison sums cost at full precision, quantizes only final totals and deltas, and applies the cost threshold strictly to those quantized values.

## Verification

- `pnpm.cmd vitest run tests/regression/compare.test.ts tests/report/render.test.ts` — 16 passed.
- `pnpm.cmd test` — 182 passed across 14 files.
- `pnpm.cmd typecheck` — passed.

## Concerns

- No CLI wiring or fixture/task work was added; those remain outside Task 6 scope.
- Threshold breaches are deliberately opt-in: a new failure only returns exit code 1 when a configured threshold is exceeded.

## Commit

`feat: compare runs and render reports`
