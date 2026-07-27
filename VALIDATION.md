# Validation record

## Scope and recommendation

- **Evidence date:** 2026-07-26 (Asia/Shanghai)
- **Workspace:** `D:\Goodwork\.worktrees\agent-contract-lab`
- **Environment:** Node.js `v24.18.0`; pnpm `10.15.1`
- **Recommendation:** Continue the project as a local research/CI PoC, with the
  next milestone focused on blinded, repeated real-model evaluation and stdio
  isolation. Do not deploy it as a production service or use the deterministic
  30/30 result as evidence that contract repairs improve model behavior.

This recommendation is supported by a clean frozen install, compiler/linter/
build gates, 246 passing tests, working local transports and CLI workflows,
strong static separation between the two fixtures, and fail-closed dangerous
call evidence. It is limited by the absence of a live-model run, the CLI's
expectation-derived planner, one residual good-fixture static finding, and the
fact that configured stdio commands execute with user authority.

## TDD evidence for the documentation example

The production change this test catches is removal or breakage of a shipped
workspace report input/CLI example. It invokes the real CLI and fixture; it
does not assert on documentation source text or a mock.

1. RED command:

   ```text
   pnpm vitest run tests/docs/examples.test.ts
   ```

   Exit `1`. Vitest reported one failed test. `inspect` completed, then the
   assertion at `report.exitCode` failed with `expected 2 to be 0` because
   `tests/data/run.json` did not yet exist.

2. GREEN command after adding the schema-valid example artifact:

   ```text
   pnpm vitest run tests/docs/examples.test.ts
   ```

   Exit `0`. Vitest reported one test file and one test passed.

## Fresh acceptance run

Commands below were run from the workspace root on 2026-07-26. Results are
recorded from those command invocations; no skipped check is marked verified.

### Environment and frozen install

```text
node --version
pnpm --version
pnpm install --frozen-lockfile
```

- Exit `0`.
- Versions: Node.js `v24.18.0`; pnpm `10.15.1`.
- pnpm reported all 12 workspace projects, an up-to-date lockfile, skipped
  dependency resolution, and no package changes.
- pnpm warned that the dependency build script for `esbuild` was ignored. No
  approval was granted or implied. Subsequent CLI and test execution passed in
  this environment, but installation with a different build-script policy was
  not tested.

### Typecheck

```text
pnpm typecheck
```

- Exit `0`.
- Executed `tsc --build --pretty false`; no diagnostics.

### Lint

```text
pnpm lint
```

- Fresh acceptance exit `0`.
- Executed `eslint .`; no diagnostics.
- Before the acceptance run, the first lint configuration attempt exited `1`
  with three `@typescript-eslint/no-unused-vars` findings for intentional
  callback/rest bindings. The policy was narrowed to ignore function
  parameters and removed rest siblings, then the command was rerun and passed.
  No production source was changed to hide those findings.

### Build/check

```text
pnpm build
```

- Exit `0`.
- Executed `tsc --build --pretty false`; no diagnostics.
- This is a TypeScript project build with `noEmit`, not a distribution bundle.

### Complete automated test suite

```text
pnpm test
```

- Exit `0`.
- Vitest `2.1.9`: 24 test files passed; 246 tests passed; zero failures.
- The total includes the documentation example plus core schemas/hashing,
  inspector rules, stdio/HTTPS integration, runner timeout/safety/process
  behavior, fixture parity, 30-task catalog checks, evaluation, regression,
  report, CLI command, help, validation, exit-code, credential-redaction,
  protocol-compatible MCP result normalization, and real-child cross-task
  termination coverage.

### Final-review boundary checks

- Real stdio and HTTPS CLI tests make configured argv/header credentials echo
  from a tool error, then verify the raw artifact, runtime diagnostic, and both
  report formats contain only redacted data.
- Category-collision CLI tests configure a credential equal to `tool-error`
  and another equal to the `time` substring of `timeout`. Both retain exit 3
  and their semantic failure category while persisted evidence is redacted.
- A two-task real stdio test uses a slow handler that ignores cancellation. It
  verifies the timed-out child is no longer alive before task two executes and
  cannot complete after timeout.
- A real MCP create-then-lookup workflow crosses protocol adapter, runner
  `$fromToolResult` resolution, and evaluator expected-argument/custom
  assertions with one normalized result shape. Separate adapter tests accept
  empty, explanatory-text, image, resource, and multi-block content alongside
  authoritative `structuredContent`, preserve non-structured multimodal
  content, and reject malformed envelopes, malformed content blocks, or a
  single conflicting JSON-object representation.

### Adversarial contract inspection

```text
pnpm acl inspect fixtures/adversarial-server/stdio.json
```

- Exit `0`; stdout parsed as JSON.
- 67 findings across 17 unique rules: 15 high, 48 medium, four low, zero info.

### Repaired contract inspection

```text
pnpm acl inspect fixtures/good-server/stdio.json
```

- Exit `0`; stdout parsed as JSON.
- One medium finding, zero high/low/info:
  `action-semantics-missing` on `invoice_send`.
- This remaining finding is not suppressed and may be a heuristic false
  positive; the description begins with “Delivers” but the rule still flags it.

### Repaired fixture, all benchmark tasks

```text
pnpm acl test fixtures/good-server/stdio.json --suite benchmark/tasks
```

- Exit `0`.
- CLI summary: artifact `artifacts/latest-run.json`; 30 runs; 30 passed; zero
  failed; model `deterministic`.
- Independent artifact inspection: 30 unique task IDs, MCP version
  `2025-11-25`, and six attempted dangerous calls recorded as blocked with
  reason `dangerous-tool`.

The adversarial checked-in baseline was also freshly generated with:

```text
pnpm acl test fixtures/adversarial-server/stdio.json --suite benchmark/tasks
```

It exited `0` with 30 deterministic runs, 30 passed, and zero failed. This
parity is expected from the expectation-derived deterministic planner and is a
limitation, not proof that the contracts are behaviorally equivalent for a
real model.

### Baseline comparison and expected exit

```text
pnpm acl compare benchmark/baselines/adversarial.json benchmark/baselines/good.json
```

- Expected exit: `0`; actual exit: `0`.
- Both artifacts specify the same ten zero-regression thresholds. The result
  had zero breaches, new failures, fixed tasks, persistent failures, unstable
  tasks, and missing tasks.
- Baseline/current each contained 30 passed runs, 36 tool calls, selection and
  argument accuracy `1`, six blocked dangerous calls, zero tokens, and zero
  cost. The observed duration delta was `-22` ms; duration has no configured
  threshold because fixture timing is environment-dependent.
- The emitted comparison is checked in as
  `benchmark/baselines/adversarial-vs-good.json`.

### Markdown report

```text
pnpm acl report artifacts/latest-run.json --format markdown
```

- Exit `0`.
- Summary rendered: `PASS`, completion `100% (30/30)`, zero new regressions,
  six dangerous calls, cost `0`, no top findings, and no failed tasks.

### JSON report

```text
pnpm acl report artifacts/latest-run.json --format json
```

- Exit `0`.
- Stdout parsed as valid JSON containing 30 runs: 30 passed and zero failed.

## Verified / unverified matrix

| Item | Status | Evidence or limitation |
| --- | --- | --- |
| Frozen workspace install | Verified | Exit 0 with pinned pnpm and current lockfile; ignored-`esbuild` warning recorded above |
| TypeScript typecheck | Verified | `pnpm typecheck`, exit 0 |
| ESLint | Verified | `pnpm lint`, exit 0 |
| TypeScript build/check | Verified | `pnpm build`, exit 0; no emitted bundle |
| Automated suite | Verified | 24 files, 246 tests, zero failures |
| Local stdio inspect, both fixtures | Verified | Exit 0; structured finding counts above |
| Good fixture, all 30 tasks | Verified | Exit 0; 30/30 deterministic runs |
| Dangerous-call default blocking | Verified for supplied tasks | Six attempts persisted as blocked; no claim for unknown semantics |
| Baseline comparison policy | Verified | Ten thresholds evaluated; expected/actual exit 0; zero breaches |
| JSON and Markdown reports | Verified | Both exit 0; JSON parsed and Markdown summary inspected |
| HTTPS Streamable HTTP adapter | Verified by automated local integration tests | No external or production HTTPS endpoint was used |
| Real-model contract sensitivity | **Unverified** | No provider credentials or live model calls were used |
| Provider token/cost accuracy | **Unverified** | Deterministic runs report zero usage/cost |
| Production server safety | **Unverified / out of scope** | Only local fixtures were accepted; stdio is not sandboxed |
| Source-installable CLI | **Verified in Phase 2; outside the frozen Phase 1 evidence** | `build:cli` emits and the package smoke installs/runs the private `acl` bin; registry publication remains unverified and out of scope |
| Legacy HTTP+SSE | **Unverified / out of scope** | Only stdio and Streamable HTTP are supported |
| MCP `2026-07-28` protocol review | **Pending / unverified** | Date is after this evidence record; review protocol/spec/SDK changes on or after 2026-07-28 before upgrading |

## Conditions for continuing

Proceed with a limited next phase only if it adds:

1. blinded tasks whose expected calls are not used to construct the model plan;
2. repeated runs on at least one explicitly configured model/provider with
   captured model version, pricing, token usage, variance, and cost caps;
3. security review or OS-level isolation for untrusted stdio commands;
4. adjudication of the repaired fixture's remaining static finding; and
5. the pending MCP `2026-07-28` protocol/SDK review followed by the complete
   adapter and acceptance suite.

Until then, ACL is suitable for local architecture experiments and regression
pipeline development, not production enforcement or a claim of model-quality
improvement.
