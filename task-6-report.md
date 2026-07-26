# Task 6 report: regression comparison and reports

## Delivered

- Added `@acl/regression` with task-state classification, aggregate deltas, configurable threshold breaches, and compare exit codes.
- Added `@acl/report` with JSON and GitHub-PR Markdown rendering, recursive sensitive-field redaction, top findings, and failed-task reproduction evidence.
- Added red-green tests for regression thresholds/deltas, report snapshots, recursive redaction, and comparison reproduction details.

## Verification

- `pnpm.cmd vitest run tests/regression/compare.test.ts tests/report/render.test.ts` — 7 passed.
- `pnpm.cmd test` — 173 passed across 14 files.
- `pnpm.cmd typecheck` — passed.

## Concerns

- No CLI wiring or fixture/task work was added; those remain outside Task 6 scope.
- Threshold breaches are deliberately opt-in: a new failure only returns exit code 1 when a configured threshold is exceeded.

## Commit

`feat: compare runs and render reports`
