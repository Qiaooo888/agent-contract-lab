# Task 4 report

## Status

Implemented Task 4 only: `@acl/task-runner` now provides a provider-neutral
`ModelAdapter`, deterministic fixture plans, an OpenAI-compatible adapter,
conservative danger classification, deny-by-default execution, a local-fixture
simulation exception, repeated task execution, deadlines, response limits,
and serializable run records that do not retain API-key literals.

No evaluator, benchmark loader, CLI, or later-task behavior was added.

## TDD evidence

- Initial RED: the required command
  `pnpm.cmd vitest run tests/runner/safety.test.ts tests/runner/deterministic.test.ts tests/runner/timeout.test.ts tests/runner/process-exit.test.ts`
  exited 1 because `@acl/task-runner` did not exist; all four suites failed at
  the missing package boundary.
- First GREEN: the same four-suite command passed 4 files / 23 tests after the
  minimal runner implementation.
- Boundary RED: after removing the untested OpenAI enforcement branches, the
  deterministic suite failed exactly four tests: absent named credential,
  excess planned tool calls, provider-reported cost above the cap, and response
  bytes above the cap all resolved instead of rejecting.
- Boundary GREEN: restoring only those enforcement branches passed the four
  required files / 27 tests.

## Final verification

```text
pnpm.cmd test
Test Files  11 passed (11)
Tests       108 passed (108)

pnpm.cmd typecheck
tsc --build --pretty false
exit 0

git diff --check
exit 0
```

## Scope and files

- Workspace wiring: `package.json`, `pnpm-lock.yaml`, `tsconfig.json`
- Package: `packages/task-runner/package.json`,
  `packages/task-runner/tsconfig.json`
- Production: `packages/task-runner/src/models.ts`,
  `packages/task-runner/src/safety.ts`,
  `packages/task-runner/src/runner.ts`,
  `packages/task-runner/src/index.ts`
- Tests: `tests/runner/helpers.ts`, `tests/runner/safety.test.ts`,
  `tests/runner/deterministic.test.ts`, `tests/runner/timeout.test.ts`,
  `tests/runner/process-exit.test.ts`

## Safety coverage

- Explicit destructive/high-risk annotations and bounded action tokens drive
  danger classification; unrelated substrings do not.
- Dangerous calls are recorded and blocked before adapter invocation.
- Simulation permits a dangerous call only for recognized local fixture server
  identifiers (`good-server`, `adversarial-server`, or explicit fixture names).
- Planning and tool calls share the task deadline; execution stops on timeout,
  abnormal tool failure, an unavailable tool, or a blocked dangerous call.
- The OpenAI-compatible adapter reads only the configured environment-variable
  name at request time, publishes only redacted configuration, caps tool calls,
  cost, response bytes, and request duration, and removes an echoed credential
  from returned data and errors.

## Concerns

- The local-fixture exception deliberately relies on a small allowlist/name
  convention because Task 7 fixture servers do not exist yet. Task 7 should keep
  those identifiers stable or add an authenticated local-fixture identity
  signal before widening this exception.
- Model cost enforcement uses provider-reported `estimated_cost_usd` or
  `estimated_cost` when available. Providers that omit cost report zero; later
  pricing support must remain provider-specific behind the adapter boundary.
- `pnpm.cmd` is required in this PowerShell environment because the `pnpm.ps1`
  shim is blocked by execution policy.

## Review fix round 1

### Root causes

- Simulation authorization trusted `NormalizedTool.serverIdentifier`, which is
  server-supplied metadata, and routed an allowed simulation through the
  ordinary mutating `callTool` path.
- Deadline wrapping received already-started promises, so a call could begin
  after expiry and active operations had no runner-provided cancellation
  signal.
- Cost enforcement trusted optional nonstandard response fields and reset its
  cap for every repeat.
- Model URL validation checked syntax only, while output limiting used
  `response.text()` before measuring bytes.
- Repeats reused adapter state without applying task setup or requiring a reset
  capability.

### RED evidence

Focused regression runs failed for each requested boundary before its fix:

- a `good-server` identifier still authorized an ordinary destructive call,
  while an adapter-bound interception capability was ignored;
- an in-flight call and OpenAI request were not aborted, an active response
  stream was not canceled, and interception began after a state-check deadline;
- unknown-cost adapters planned, aggregate repeats exceeded their cap, budget
  hints enlarged caps, missing token usage was accepted, and provider over-cap
  failures did not stop repeats;
- external HTTP, URL userinfo/query/fragment credentials were accepted, and
  oversized bodies were fully buffered without early stream cancellation; and
- a mutating repeated fixture returned incrementing state and adapters without
  reset support still planned every repeat.

### GREEN behavior

- Dangerous simulation now requires an out-of-band capability bound to the
  tool adapter. It always calls `interceptTool`, never ordinary `callTool`, and
  hashes before/after fixture snapshots to verify unchanged state. Server names
  no longer authorize execution.
- Deadline checks invoke operation factories only after confirming remaining
  time. Model planning, fixture reset/snapshots/interception, and tool calls
  receive `AbortSignal`; both active provider requests and streaming reads are
  canceled at the task deadline.
- Deterministic adapters explicitly declare zero cost. Metered adapters require
  configured token pricing, a worst-case preflight estimate, standard
  `prompt_tokens`/`completion_tokens`, and a cap that internal hints cannot
  enlarge. Aggregate repeat budgets stop on `cost-cap` or `cost-unknown`.
- External model endpoints require HTTPS; HTTP is restricted to exact loopback
  hosts. Userinfo, credential-like query keys, and all fragments are rejected.
  Content length is rejected before reading, and streaming chunks are canceled
  as soon as the byte cap is crossed.
- Repeats require `resetTask`, apply the declarative setup before every run, and
  fail closed before planning if isolated state cannot be established.

### Fresh verification

```text
pnpm.cmd vitest run tests/runner/safety.test.ts tests/runner/deterministic.test.ts tests/runner/timeout.test.ts tests/runner/process-exit.test.ts
Test Files  4 passed (4)
Tests       45 passed (45)

pnpm.cmd test
Test Files  11 passed (11)
Tests       126 passed (126)

pnpm.cmd typecheck
tsc --build --pretty false
exit 0

git diff --check
exit 0
```

### Review-fix commit

`fix: harden task runner safety boundaries`

### Remaining concerns

- The application layer must expose the trusted local-fixture simulation
  capability only for controlled fixture adapters; server contract metadata is
  intentionally insufficient.
- Preflight token count uses UTF-8 request bytes as a conservative upper bound,
  then reconciles against standard provider token usage. Provider usage that is
  absent or invalid fails closed.

## Review fix round 2

### Root causes and RED evidence

- The deadline wrapper aborted a signal but had no adapter lifecycle hook. A
  real spawned Node child deliberately ignored the signal; `runTask` returned
  while the child remained active and `close` was never called.
- Query-secret filtering missed generic `key`, `sig`, signature, private-key,
  and camel-cased `AWSAccessKeyId` parameter names.
- Simulation state-after verification followed only a successful interception.
  Interceptions that mutated then threw or were aborted at the deadline produced
  only one snapshot and hid the state violation.
- `runRepeated` initialized its budget from the model policy cap, overwriting a
  smaller explicit `RunnerOptions.costBudget`; all three plans ran when a 0.5
  aggregate budget could fund only one 0.3-cost plan.

### GREEN behavior

- `ToolAdapter` now exposes `cancelActiveCall` and `close` lifecycle
  capabilities. On timeout, the runner aborts the signal and awaits cancellation
  or closure before returning. The integration test spawns a real child, waits
  for its `spawn` event, ignores the call signal, and verifies the child `exit`
  event and exit/signal status were observed before `runTask` completed.
- Model URL validation conservatively rejects credential-bearing query names,
  including keys, access-key aliases, signatures, auth/bearer data, passwords,
  secrets, tokens, assertions, JWTs, private/session values, and earlier
  credential patterns. Rejected URLs never enter persisted model configuration.
- Simulation after-state verification is in `finally`, uses a fresh integrity
  signal after the task deadline, and runs after success, throw, or timeout. A
  changed or unverifiable state is recorded as
  `simulation-state-violation`, overriding the less-safe underlying failure.
- Aggregate repeat budget starts at the minimum of the adapter policy cap and
  explicit runner budget, then decrements by every completed run cost and stops
  before the next unaffordable plan.

### Fresh verification

```text
pnpm.cmd vitest run tests/runner/safety.test.ts tests/runner/deterministic.test.ts tests/runner/timeout.test.ts tests/runner/process-exit.test.ts
Test Files  4 passed (4)
Tests       57 passed (57)

pnpm.cmd test
Test Files  11 passed (11)
Tests       138 passed (138)

pnpm.cmd typecheck
tsc --build --pretty false
exit 0

git diff --check
exit 0
```

### Review-fix commit

`fix: close remaining task runner safety gaps`

### Remaining concern

- Adapter lifecycle capabilities are an application boundary: adapters that
  cannot reliably honor `AbortSignal` must provide a cancellation or close
  method that resolves only after the active child/call has terminated. The
  runner now waits for that guarantee rather than returning early.

## Review fix round 3

### Root causes and RED evidence

- Trusted fixture interception had no required cancellation or close path. A
  stubborn interceptor ignored `AbortSignal`, returned control at the task
  deadline, and mutated fixture state afterward; cancellation was never called.
- The post-interception snapshot used a fresh signal but no deadline, so a
  snapshot promise that never settled also prevented `runTask` from settling.
- Tool timeout correctly invoked the adapter `close` fallback, but repeats
  treated that closed adapter as reusable. The regression performed three model
  plans, tool calls, and closes instead of stopping after the first timeout.

### GREEN behavior

- `LocalFixtureSimulationCapability` now requires an available
  `cancelIntercept` or `close` lifecycle path at runtime before a dangerous
  interception is authorized. Unsupported simulations are blocked before the
  interceptor executes.
- Interception timeout invokes and awaits the simulation terminator. Ordinary
  interceptor rejection also confirms termination before integrity checking.
  The final snapshot begins only after successful completion or confirmed
  termination, so the stubborn mutation timer is cancelled before the runner
  snapshots or returns.
- Post-interception state verification has its own positive, bounded
  `simulationIntegrityTimeoutMs` window (1,000 ms by default). A hanging or
  failed snapshot is recorded as `simulation-state-violation`, preserving the
  fail-closed result even after the task deadline has expired.
- Any timeout path that must fall back to `close` marks the outer tool adapter
  unusable immediately. `runRepeated` checks this state after the run and stops
  before another reset, model plan, or tool call; adapters with a successful
  cancellation method remain eligible for reuse.

### Fresh verification

```text
pnpm.cmd vitest run tests/runner/deterministic.test.ts tests/runner/safety.test.ts tests/runner/timeout.test.ts tests/runner/process-exit.test.ts
Test Files  4 passed (4)
Tests       61 passed (61)

pnpm.cmd test
Test Files  11 passed (11)
Tests       142 passed (142)

pnpm.cmd typecheck
tsc --build --pretty false
exit 0

git diff --check
exit 0
```

### Review-fix commit

`fix: finalize task runner termination safety`

### Remaining concern

- Lifecycle methods are confirmation boundaries: `cancelIntercept`,
  `cancelActiveCall`, and `close` implementations must resolve only after their
  active operation has actually stopped. The runner deliberately awaits that
  contract before returning or taking the post-simulation snapshot.

## Review fix round 4

### Root cause and RED evidence

- `terminateSimulation` placed `cancelIntercept` and `close` in one `try`
  block. A rejected cancellation jumped directly to the integrity error path,
  skipping closure, suppressing the final snapshot, and leaving the adapter
  eligible for another repeat.
- The regression attached a real spawned Node child to a dangerous fixture
  interceptor. With cancellation deliberately rejecting, the current runner
  produced two runs instead of one while the child remained active until test
  cleanup.

### GREEN behavior

- Cancellation failure is retained as context and immediately falls through to
  `close` when available. The adapter is marked unusable before closure begins,
  and the runner awaits closure as the confirmed termination boundary.
- After the real child emits `exit`, the runner performs the final fixture
  snapshot, records the original timeout, and stops `runRepeated` before a
  second model plan or interception. If close also fails, the combined failure
  remains a fail-closed `simulation-state-violation`.

### Fresh verification

```text
pnpm.cmd vitest run tests/runner/deterministic.test.ts tests/runner/safety.test.ts tests/runner/timeout.test.ts tests/runner/process-exit.test.ts
Test Files  4 passed (4)
Tests       62 passed (62)

pnpm.cmd test
Test Files  11 passed (11)
Tests       143 passed (143)

pnpm.cmd typecheck
tsc --build --pretty false
exit 0

git diff --check
exit 0
```

### Review-fix commit

`fix: close simulations after cancellation failure`

## Review fix round 5

### Root cause and RED evidence

- A rejected `cancelIntercept` was retained as integrity-error context, but the
  adapter was added to the unusable set only inside the optional `close`
  branch. A cancel-only adapter therefore remained reusable while its dangerous
  interception was still active.
- The focused regression expected one run but received two. The second repeat
  incurred another model plan, dangerous interception, and failed cancellation.

### GREEN behavior

- The `cancelIntercept` rejection branch now marks the outer tool adapter
  unusable immediately, regardless of whether a `close` fallback exists.
- When `close` is available, the existing fallback remains optional and is
  still awaited before termination is considered confirmed. Without `close`,
  the run remains a fail-closed `simulation-state-violation`, and
  `runRepeated` stops before another reset, plan, or interception.

### Fresh verification

```text
pnpm.cmd vitest run tests/runner/safety.test.ts tests/runner/deterministic.test.ts tests/runner/timeout.test.ts tests/runner/process-exit.test.ts
Test Files  4 passed (4)
Tests       63 passed (63)

pnpm.cmd test
Test Files  11 passed (11)
Tests       144 passed (144)

pnpm.cmd typecheck
tsc --build --pretty false
exit 0

git diff --check
exit 0
```

### Review-fix commit

`fix: retire simulations after cancellation failure`
