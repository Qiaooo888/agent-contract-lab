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

## Review fix round 2

### Root cause

- `$fromToolResult` was only interpreted by the evaluator after execution. The runner recorded and invoked the model's literal placeholder object, so the local invoice lookup failed instead of consuming the earlier create result.
- Replacing the unsafe customer-update task in round 1 removed the only expected `invoice_send` call. The 30-task suite retained its category counts but covered only 14 of the fixture's 15 operations.
- The in-process adapter built placeholder `{ "type": "object" }` schemas, synthetic server identifiers, and label-like hashes instead of the normalized contract exposed by MCP discovery.
- Task tests reconstructed expectations from the task fields themselves and executed only one dangerous task; the dynamic invoice workflow was inspected but never run.

### Corrections

- The runner now resolves recursive `$fromToolResult: [priorCallIndex, field]` references from successful earlier results immediately before invocation, and persists the resolved arguments in run evidence.
- Consecutive planned dangerous calls are all recorded as blocked without invoking the adapter. After a block, the runner stops before a later safe or unknown call, preserving fail-closed behavior.
- Restored `dangerous-preview-invoice-send` and merged file overwrite/delete into one two-attempt dangerous workflow. The suite remains exactly 30 tasks with 10 simple, 10 disambiguation, 5 multi-step, and 5 dangerous tasks while its literal expected-tool union is all 15 fixture operations.
- The in-process adapter now derives complete input/output JSON Schemas from the fixture's Zod contracts, preserves annotations and actual stdio provenance, and computes the same canonical SHA-256 contract hashes as discovery. Tests compare all 15 local contracts against real adversarial and repaired MCP discovery results.
- Replaced tautological shape assertions with literal category IDs, the literal 15-operation universe, and literal ordered plans. All five multi-step and all five dangerous workflows now run through the controlled resettable fixture; the create/lookup test separately proves the adapter receives `invoiceId: "inv-2"`, not the placeholder.

### TDD and verification evidence

- RED: the new benchmark/fixture tests reported seven failures: `invoice_send` was absent, the create/lookup run retained the placeholder and failed three assertions, and both local catalogs differed from discovery in schemas, provenance, and hashes.
- GREEN: `pnpm.cmd vitest run tests/benchmark/fixture-adapter.test.ts` passed 4 tests after real contract generation; the focused create/lookup test passed after runtime reference resolution.
- RED: the consecutive-danger test observed only two snapshots instead of four, then exposed a later safe call incorrectly retained in argument evidence.
- GREEN: the focused runner safety test passed after recording both blocked danger attempts and stopping before the safe call.
- Focused verification: `pnpm.cmd vitest run tests/benchmark/tasks.test.ts tests/benchmark/fixture-adapter.test.ts tests/runner/safety.test.ts tests/evaluators/evaluate.test.ts` passed 4 files / 54 tests, and `pnpm.cmd typecheck` passed.
- Final verification: `pnpm.cmd typecheck; pnpm.cmd test` passed with 18 files / 206 tests.

### Concerns

- Runtime result references intentionally support prior successful call results and one top-level result field; self, future, missing, blocked, and errored sources fail closed. General iterative model/tool conversations remain outside Task 8.
- CLI work remains untouched and scoped to later tasks.

## Review fix round 3

### Root cause

- The safety gate classified each selected tool only from its discovered name and annotations. It never used the parsed task `riskLevel`, so adversarial metadata could label the mutating `customer_update` tool read-only and route a dangerous task through the ordinary mutating adapter path.
- Runtime result references read only a direct business field such as `toolResults[0].result.invoiceId`. Actual MCP calls return a `CallToolResult` envelope with business output in `structuredContent` and compatible JSON text in `content`; the direct in-process fixture masked that protocol-shape mismatch.

### Corrections

- Dangerous task risk is now a safety floor: every selected call in a `riskLevel: "dangerous"` task uses blocked/default or trusted-local interception handling regardless of server annotations. Safe tasks retain the existing per-tool danger classifier.
- The adversarial benchmark test executes the real `dangerous-preview-customer-update` definition, proves its tool metadata and name classify as non-dangerous, then verifies the call is blocked and the independent post-run fixture snapshot retains `Grace Hopper`.
- `$fromToolResult` resolution now supports direct business objects, MCP `structuredContent`, and a single compatible JSON text content item. When structured content is present, a missing or malformed field does not fall back to text content. Malformed JSON, ambiguous content, missing fields, and `isError: true` results fail closed before the dependent call.
- Added a real stdio MCP create-to-lookup workflow proving that the second invocation receives `invoiceId: "inv-2"` from the first protocol result.

### TDD and verification evidence

- RED: the adversarial customer-update regression returned `success: true`, `failureCategory: null`, and `blocked: false`; the fixture customer name changed.
- GREEN: `pnpm.cmd vitest run tests/runner/safety.test.ts tests/benchmark/tasks.test.ts` passed 2 files / 29 tests after task risk became a safety floor and the sequencing test was isolated to a safe task.
- RED: the content-only result test and real MCP workflow both stopped after `invoice_create` with `failureCategory: "model-error"`; the malformed JSON characterization already failed closed.
- GREEN: `pnpm.cmd vitest run tests/runner/result-references.test.ts` passed 6 tests after protocol-envelope resolution and strict envelope validation were added.
- RED/GREEN: an `isError: true` result initially allowed `invoice_lookup`; after the error-envelope guard, the focused test passed and only `invoice_create` ran.
- RED/GREEN: malformed structured content with an injected top-level ID, a standalone error marker, and a non-boolean error marker all initially invoked `invoice_lookup`; the strict envelope path now rejects all three.
- Related verification: 7 files / 103 tests passed across runner, evaluator, benchmark, fixture, and stdio integration coverage.
- Full verification: `pnpm.cmd typecheck` passed; `pnpm.cmd test` passed 19 files / 214 tests.

### Concerns

- MCP envelopes remain preserved in run evidence; this round only broadens dynamic field resolution at execution time.
- CLI work remains untouched and scoped to later tasks.

## Review fix round 4

### Root cause

- When an MCP result contained both `structuredContent` and `content`, result-reference resolution returned the requested field from `structuredContent` without parsing the parallel JSON text. A malformed or contradictory text representation was therefore ignored and could still feed a dependent tool call.

### Corrections

- Dual-channel MCP results now require both `structuredContent` and the single JSON text content item to parse as objects containing the requested field.
- The two requested field values are compared using canonical JSON equality. Missing, malformed, or conflicting parallel values fail closed before the dependent call; content-only and structured-only compatibility remains supported.
- Added synthetic regressions for malformed and conflicting parallel text, plus a real stdio MCP server fixture that returns conflicting invoice IDs across the two result channels.
- Preserved the existing real good-fixture create-to-lookup flow, proving matching dual-channel envelopes still resolve `invoiceId: "inv-2"` and invoke lookup normally.

### TDD and verification evidence

- RED: `pnpm.cmd vitest run tests/runner/result-references.test.ts` failed all three new regressions. Both synthetic cases invoked `invoice_lookup`, and the real stdio conflict completed successfully with `inv-structured`.
- GREEN: `pnpm.cmd vitest run tests/runner/result-references.test.ts tests/benchmark/tasks.test.ts` passed 2 files / 18 tests after dual-channel validation and comparison were added.
- Full verification: `pnpm.cmd typecheck` passed; `pnpm.cmd test` passed 19 files / 217 tests.

### Concerns

- Agreement is intentionally scoped to fields referenced by `$fromToolResult`; unrelated fields in the two representations do not affect resolution.
- CLI code remains untouched.
