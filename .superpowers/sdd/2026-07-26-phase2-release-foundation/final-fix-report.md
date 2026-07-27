# Phase 2 release-foundation final-fix report

## Outcome

All nine release-foundation review findings were reproduced with focused tests,
fixed at their root boundaries, and verified together. The final repository
suite passed 33 test files and 341 tests with zero failures. The bundled CLI,
private offline-install package smoke, and credential-free composite Action
inspect/test/compare paths all passed.

No production endpoint, provider model, real credential, network publication,
Git push, tag push, registry publish, hosted GitHub Action, or Marketplace
operation was used. MCP remains pinned to `2025-11-25` and
`@modelcontextprotocol/sdk` remains pinned to `1.29.0`; package manifests and
`pnpm-lock.yaml` have no changes from this fix wave.

## Root-cause investigation and corrections

### 1. Positional test execution did not default to dry-run

- **Root cause:** `TestConfiguration.safetyMode` was optional, and positional
  server-config execution left it undefined. `configuredTools` treated that as
  a bypass and returned the discovered catalog unchanged.
- **Correction:** safety mode is required internally, and the positional path
  explicitly selects `dry-run`. The configured catalog marks every tool
  dangerous unless it has a confirmed read-only annotation and a recognized
  non-mutating action name.
- **Fail-closed refinement:** server-supplied `readOnlyHint: true` is not an
  authorization grant. Known mutation verbs remain blocked despite that hint,
  and unknown action verbs fail closed. Only an allowlisted read action such as
  `get`, `list`, `lookup`, `read`, `search`, or `check` may execute when the
  contract also declares it read-only.
- **Evidence:** positional adversarial `customer_update` is blocked even when
  mislabeled read-only; project dry-run blocks unconfirmed tools; runner unit
  tests cover recognized reads, recognized writes, and an unknown `apply`
  action.

### 2. Initialized fixture projects lost isolation metadata and repeats reset the wrong state

- **Root cause:** `acl init` loaded `localFixture` as ACL metadata but omitted it
  from `acl.config.json`. When fixture metadata was present, the CLI attached
  reset/snapshot methods from a separate in-process fixture adapter while tool
  calls went to the configured MCP child, so a repeat did not reset the
  measured server process.
- **Correction:** the strict project schema carries optional `localFixture`
  metadata for stdio only, and `init` preserves it. For every setup/repeat, the
  task adapter validates fixture setup, closes the measured MCP connection,
  reconnects the exact configured server, rediscovers its catalog, and verifies
  that catalog against the declared trusted fixture. This gives each repeat a
  fresh measured server process rather than resetting unrelated memory.
- **Evidence:** a stateful-read fixture changes its own state after the first
  lookup. An initialized project run with repeat count two observes pristine
  data in both repeats, proving the actual MCP server was restarted.

### 3. CLI-generated files could follow symbolic-link parents

- **Root cause:** init, run artifacts, baselines, and Action-oriented JSON
  outputs used direct `mkdir`/`writeFile` operations. Baseline protected only
  final-path existence, while generated paths could traverse a symlink or
  Windows junction to an unintended target.
- **Correction:** all CLI-generated/configured output paths use one artifact
  writer. It walks every parent component with `lstat`, creates missing
  directories one component at a time, rejects symlinks/junctions and
  non-directory parents, rejects a symlink final target, writes a mode-0600
  same-directory temporary file, and completes with atomic replacement or
  exclusive hard-link creation according to the command's overwrite policy.
  The policy covers init templates, `artifacts/latest-run.json`, immutable
  baselines, and inspect/compare `--json-output` files.
- **Evidence:** tests put an init output directory, a run-artifact directory,
  and a baseline parent behind a junction/symlink and prove the command exits
  invalid-input without modifying the outside sentinel.

### 4. Compare accepted tampered baseline envelopes as generic run containers

- **Root cause:** `loadRuns` extracted `runs` and `thresholds` from any object
  with a runs array, bypassing `BaselineArtifactSchema`; the baseline schema
  itself validated hash syntax but did not recompute the envelope fingerprint.
- **Correction:** baseline-shaped objects are parsed as complete strict
  baseline artifacts. `BaselineArtifactSchema` recomputes the stable hash of
  the entire envelope excluding `fingerprint` and rejects any mismatch before
  compare sees the runs.
- **Evidence:** core parsing rejects a changed persisted envelope with its old
  fingerprint, and CLI compare exits invalid-input for the same tamper.

### 5. The CLI invented provider pricing and had two conflicting repeat policies

- **Root cause:** the project schema exposed an OpenAI-compatible model without
  pricing fields, so the CLI supplied fake `$1/$1M` rates. The adapter also had
  its own repeat setting while CLI execution independently repeated tasks.
- **Correction:** the release-foundation CLI rejects OpenAI-compatible project
  configurations before server connection or environment-variable credential
  access. The explicit-pricing task-runner adapter remains available for
  library callers that own one pricing and repeat policy. Documentation and the
  design record now state this boundary rather than claiming an audited CLI
  provider path.
- **Evidence:** a CLI test supplies an OpenAI project with an unset credential
  name and a deliberately invalid server command. The command exits
  invalid-input with the explicit library-only policy and reports neither a
  server-spawn error nor the credential name, proving rejection precedes those
  paths.

### 6. The example Action workflow exercised only inspection

- **Root cause:** the checked-in workflow demonstrated static-only inspect, so
  no-key test and compare release paths had neither workflow wiring nor a real
  bundled-CLI acceptance test.
- **Correction:** the example workflow now runs and uploads separate redacted
  artifacts for inspect, deterministic local-fixture test, and checked-in
  baseline compare. A checked-in fixture project config supplies only local,
  credential-free inputs.
- **Evidence:** Action metadata tests require all three steps/uploads. The
  bundled Action E2E test invokes all three real modes, validates their JSON
  artifacts, and checks each Markdown step summary.

### 7. Project thresholds accepted unsupported and invalid values

- **Root cause:** project configuration used `z.record(string, number)`, while
  comparison separately implemented an allowlist and non-negative finite-value
  checks. Invalid project policy could therefore load successfully and fail or
  diverge later.
- **Correction:** one strict `RegressionThresholdsSchema` defines the exact
  supported keys and finite non-negative values. Project loading and generic
  compare-input loading share it.
- **Evidence:** project tests reject an unknown threshold and a negative
  supported threshold; existing compare threshold behavior remains green.

### 8. Action inspect and compare invoked dynamic CLI work twice

- **Root cause:** the Action ran inspect/compare once for JSON and again for
  Markdown. A mutable server or changing input could make the exit status,
  uploaded artifact, and summary describe different observations.
- **Correction:** inspect and compare accept `--json-output`. One CLI invocation
  emits the selected stdout format and atomically persists redacted JSON. The
  Action uses that single exit code/stdout/artifact tuple and validates the
  persisted JSON before exposing it.
- **Evidence:** runner tests assert one inspect invocation and one compare
  invocation. CLI tests prove Markdown stdout and valid JSON persistence from
  a single command.

### 9. Release documentation still described the Phase 1 no-bundle boundary

- **Root cause:** `DECISIONS.md`, `VALIDATION.md`, and related handoff prose
  retained the historical source-only/no-distribution statement after Phase 2
  added a private source-installable CLI.
- **Correction:** the Phase 1 decision is explicitly historical and superseded
  only for source-installable packaging. Validation distinguishes the verified
  private offline-install CLI from unverified registry publication. README,
  CLI README, changelog, design, Action documentation, and PoC validation now
  align with the deterministic-only CLI, three Action modes, symlink-safe
  artifacts, fixture restart behavior, and publication boundary.
- **Evidence:** documentation examples execute in the full suite, the private
  package smoke installs the packed CLI offline and runs its bin, and the final
  validation record reports the expanded 340-test result.

## TDD evidence

The first focused RED run was:

```text
pnpm.cmd vitest run tests/core/baseline.test.ts tests/cli/init.test.ts tests/cli/baseline.test.ts tests/cli/commands.test.ts tests/action/runner.test.ts tests/action/metadata.test.ts tests/action/e2e.test.ts tests/docs/examples.test.ts
```

It exited 1 with 17 intended failures and 81 passes. Those failures reproduced
the missing local-fixture preservation/restart, positional dry-run bypass,
read-only mutation bypass, symlink write-through, baseline tamper acceptance,
OpenAI CLI policy, strict thresholds, Action three-mode coverage, single
invocation, and JSON-output behaviors.

The final unknown-action safety refinement was added as a separate RED test:

```text
pnpm.cmd vitest run tests/runner/safety.test.ts
```

It exited 1 with the new unknown `customer_apply` case failing (`expected false
to be true`) and 27 existing tests passing. After the read-action allowlist was
implemented, the same file passed 28/28.

The combined focused GREEN run was:

```text
pnpm.cmd vitest run tests/core/baseline.test.ts tests/runner/safety.test.ts tests/cli/init.test.ts tests/cli/baseline.test.ts tests/cli/commands.test.ts tests/action/runner.test.ts tests/action/metadata.test.ts tests/action/e2e.test.ts tests/docs/examples.test.ts
```

It exited 0: 9 files passed, 126 tests passed, zero failures.

## Final verification

| Command | Result |
| --- | --- |
| `git diff --check` | Exit 0; only Git's expected LF-to-CRLF working-copy warnings |
| `pnpm.cmd lint` | Exit 0; no ESLint diagnostics |
| `pnpm.cmd typecheck` | Exit 0; no TypeScript diagnostics |
| `pnpm.cmd build:cli` | Exit 0; root build passed and esbuild emitted the 2.9 MB bundled CLI |
| `node apps/cli/dist/index.js --help` | Exit 0; all six commands and four exit-code categories listed |
| Focused final-fix matrix above | Exit 0; 9 files / 126 tests |
| `pnpm.cmd test` | Exit 0; 33 files / 341 tests, including offline package install/bin smoke and Action E2E |
| `git diff -- pnpm-lock.yaml packages/protocol-adapters/package.json fixtures/fixture-runtime/package.json` | Empty; protocol, SDK, and package pins unchanged |

The full suite's Action E2E used the built local CLI and local stdio fixture for
inspect and test, then compared the locally generated redacted test artifact
with itself. Its separate redaction E2E used a synthetic test-only secret and
verified that it was absent from the Action artifact and summary. Neither test
contacted a production endpoint or provider.

## Files and release boundary

Production changes are limited to CLI configuration/commands/artifact writing,
baseline validation, task-runner safety classification, local fixture/test
helpers, the composite Action/example workflow, and release documentation.
The new `.github/agent-contract-lab.fixture.json` is a credential-free local
fixture configuration for the example workflow.

The unrelated untracked plan at
`docs/superpowers/plans/2026-07-26-phase2-release-foundation.md` existed before
this fix wave and was intentionally neither modified nor included.

## Unresolved risks and deferred work

- Real-model quality, provider pricing/token accuracy, and variance remain
  unverified. The CLI intentionally rejects that route.
- Configured stdio commands still execute with caller authority; this work does
  not add an OS sandbox or make production-server safety claims.
- Registry publication, hosted-runner validation, GitHub Marketplace release,
  legacy SSE, and protocol versions after MCP `2025-11-25` remain out of scope.
- The repaired fixture's one medium static action-semantics finding remains
  documented and unsuppressed.

There are no unresolved blockers for the scoped Phase 2 release-foundation
final-fix wave.

## Final re-review closure: removed baseline integrity fields

A final re-review identified one additional downgrade path in the baseline
loader. `loadRuns` recognized a baseline only when at least one of
`fingerprint`, `taskSetHash`, or `contractHash` was present. Removing all three
from an otherwise baseline-shaped envelope left `schemaVersion`, `name`,
`createdAt`, `model`, `thresholds`, and `runs`, but routed the object to the
generic runs-wrapper branch. Compare therefore accepted evidence whose complete
baseline integrity contract had been removed.

The focused regression test was added before production code and run with:

```text
pnpm.cmd vitest run tests/cli/commands.test.ts -t "baseline-shaped envelope with all integrity fields removed"
```

The RED run exited 1 because compare returned exit 0 instead of invalid-input
exit 2. The loader now identifies a runs envelope as baseline-shaped when it
contains stable baseline metadata (`schemaVersion`, `name`, `createdAt`,
`model`, or any integrity field), then requires the complete strict
`BaselineArtifactSchema`. Deleting the integrity trio can no longer change the
artifact type. Plain run arrays, single run results, and minimal
`{ runs, thresholds }` wrappers retain their existing support.

Fresh verification for this closure:

| Command | Result |
| --- | --- |
| Targeted RED command above, before implementation | Exit 1; expected exit 2, received 0 |
| Targeted command after implementation | Exit 0; 1 passed / 37 skipped |
| `pnpm.cmd vitest run tests/cli/commands.test.ts tests/cli/baseline.test.ts tests/core/baseline.test.ts` | Exit 0; 3 files / 48 tests |
| `git diff --check` | Exit 0; only expected LF-to-CRLF warnings |
| `pnpm.cmd lint` | Exit 0 |
| `pnpm.cmd typecheck` | Exit 0 |
| `pnpm.cmd build:cli` | Exit 0; bundled CLI emitted at 2.9 MB |
| `node apps/cli/dist/index.js --help` | Exit 0 |
| `pnpm.cmd test` | Exit 0; 33 files / 341 tests |

This closure used only local fixture/test artifacts and did not change the
protocol, SDK, dependency lock, credential, publication, or production-call
boundaries recorded above.
