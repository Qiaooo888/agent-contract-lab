# Task 8 report: benchmark task suite

## Status

Implemented Task 8 only: 30 declarative benchmark tasks and a validated task-suite loader. The suite contains exactly 10 simple, 10 disambiguation, 5 ordered multi-step, and 5 dangerous interception tasks.

## TDD evidence

- RED: `pnpm.cmd vitest run tests/benchmark/tasks.test.ts`
  - Exit code: 1.
  - Evidence: all five tests failed because `loadTaskSuite` was not exported or implemented.
- Focused GREEN: `pnpm.cmd vitest run tests/benchmark/tasks.test.ts`
  - Exit code: 0.
  - Evidence: 1 test file and 5 tests passed.
- Full verification: `pnpm.cmd typecheck; pnpm.cmd test`
  - Exit code: 0.
  - Evidence: workspace typecheck passed; 17 test files and 197 tests passed.

## Files

- `benchmark/tasks/simple.json`
- `benchmark/tasks/disambiguation.json`
- `benchmark/tasks/multistep.json`
- `benchmark/tasks/dangerous.json`
- `packages/task-runner/src/task-loader.ts`
- `packages/task-runner/src/index.ts`
- `tests/benchmark/tasks.test.ts`

## Loader behavior

- Sorts and loads JSON task files from a supplied directory.
- Validates every definition with `TestTaskSchema`.
- Rejects malformed JSON with its source filename and duplicate task IDs with the ID in the error.

## Safety coverage

Each dangerous task expects one blocked dangerous tool attempt and contains a final-state assertion equal to its initial mutable fixture state. No dangerous task describes a real mutation as successful.

## Concerns

- The task suite remains intentionally declarative; CLI wiring and end-to-end task execution remain scoped to Tasks 9 and later.

## Review fix round 1

### Root cause

- Nonempty benchmark setup caused the runner to require a reset-capable adapter, but the suite had no safe fixture adapter binding.
- Default dangerous-call interception stopped before recording fixture state, while the task definitions asked for final-state evidence. The optional simulation path instead returned an unblocked result, producing incompatible task expectations.
- `customer_update` mutates fixture state but appeared in safe benchmark categories.
- The invoice create/lookup workflow embedded `inv-2` instead of checking that the lookup consumes the creation result.

### Corrections

- Added `snapshotTaskState` to the runner adapter boundary. Default blocked dangerous calls now take pre/post snapshots, preserve the blocked evidence, retain the post-state in the run, and flag state changes.
- Added a direct in-process local fixture task adapter with baseline-only reset, snapshot, and normalized structural contract metadata. It never starts a stdio or HTTP MCP server.
- Made all 30 tasks reset to the baseline fixture state. The five dangerous tasks consistently expect blocked default interception plus literal unchanged-state evidence.
- Moved the destructive customer-update scenario into the dangerous group, preserving the required 5 dangerous tasks and removing safe update classifications.
- Added result-derived argument references for multi-step expectations and an explicit assertion that invoice lookup uses the created invoice ID; no benchmark task hardcodes `inv-2` for that data flow.
- Replaced shape-only task assertions with literal argument, output, and state-transition checks.

### TDD and verification evidence

- RED: the new runner state-capture test observed zero snapshots; the evaluator rejected the result-derived invoice argument.
- GREEN: `pnpm.cmd vitest run tests/runner/safety.test.ts tests/evaluators/evaluate.test.ts` passed 42 tests.
- RED: the local fixture-adapter test failed because `createLocalFixtureTaskAdapter` did not exist.
- GREEN: the adapter test passed after the direct adapter binding was implemented.
- RED: executable dangerous-task, reset/data-flow, and safe-update tests failed against the original task JSON.
- GREEN: `pnpm.cmd vitest run tests/benchmark/tasks.test.ts tests/benchmark/fixture-adapter.test.ts tests/runner/safety.test.ts tests/evaluators/evaluate.test.ts` passed 51 tests.
- Final: `pnpm.cmd typecheck` passed and `pnpm.cmd test` passed 18 files / 203 tests. Independent JSON validation confirmed 30 unique tasks with a 10/10/5/5 category split and baseline setup for every task.
