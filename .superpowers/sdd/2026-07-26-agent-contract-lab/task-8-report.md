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
