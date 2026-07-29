# Frozen Phase 1 PoC validation

## Frozen target and scope

This record freezes the Phase 1 proof of concept (PoC) at commit
`ca8947d32330b0505b6921785af619b92014d83b`
(`fix: preserve run semantics and valid MCP results`). The local annotated tag
`v0.1.0-poc` names that commit. It is a local Git reference only; no tag was
pushed, no package was published, and this record does not imply either action.

The frozen compatibility baseline is MCP `2025-11-25` with
`@modelcontextprotocol/sdk` `1.29.0`. It covers the supplied local fixture
implementations over stdio and HTTPS Streamable HTTP. It does not claim legacy
HTTP+SSE, a public server, or a production endpoint was validated.

Later current-branch work may validate additional local compatibility paths,
but it does not change this frozen record. In particular, any MCP
`2026-07-28` beta-client fixture evidence is documented separately as a
local-only PoC and must not be read back into the `v0.1.0-poc` claim.

## Recorded acceptance evidence

The following are historical facts from the validated `ca8947d` acceptance
record in `VALIDATION.md`; they are not a claim that later work was included in
that acceptance run.

| Item | Recorded result |
| --- | --- |
| Environment | Node `v24.18.0`; pnpm `10.15.1`; Microsoft Windows 11 Pro, version `10.0.26200`, build `26200` |
| Fixture contract surface | 15 fixture tools per local fixture server |
| Benchmark catalog | 30 tasks: 10 simple, 10 disambiguation, five multi-step, and five dangerous-operation tasks |
| Automated suite | 24 test files / 246 tests passed, zero failures |
| Good-fixture benchmark | 30/30 passed using the `deterministic` offline planner |
| Safety evidence | Six attempted dangerous calls were recorded as blocked with reason `dangerous-tool` |
| Usage and cost | Zero tokens and zero cost for the deterministic runs |
| Baseline comparison | `-22 ms` duration delta; no duration threshold was configured |

The deterministic benchmark verifies the local fixture execution, evaluation,
safety blocking, persistence, comparison, and reporting path. Its expectation-
derived planner and zero-cost outcome are **not evidence of real-model quality**
or of contract sensitivity for a provider model. No real-model call, provider
credential, token measurement, or production safety validation is represented
by this evidence.

## Phase 2 release-foundation acceptance

This is a separate validation run on 2026-07-27 against the Phase 2 working
tree. It does not alter or retroactively expand the frozen Phase 1 PoC record
above. The environment was Node `v24.18.0`, pnpm `10.15.1`, and Microsoft
Windows 11 Pro version `10.0.26200`, build `26200`. PowerShell policy blocked
the `pnpm.ps1` shim, so the equivalent Windows executable `pnpm.cmd` was used;
CLI arguments were unchanged.

| Command or check | Actual result |
| --- | --- |
| `pnpm.cmd install --frozen-lockfile` | Exit 0; all 12 workspace projects were already locked and up to date |
| `pnpm.cmd lint` | Exit 0 |
| `pnpm.cmd typecheck` | Exit 0 |
| `pnpm.cmd build` | Exit 0; completed the no-emit TypeScript project check |
| `pnpm.cmd build:cli` | Exit 0; emitted `apps/cli/dist/index.js` (reported as 2.9 MB by esbuild) |
| `pnpm.cmd test` | Exit 0; 33 test files and 341 tests passed, zero failures |
| `node apps/cli/dist/index.js --help` | Exit 0; listed all six commands and the four documented exit codes |
| `pnpm.cmd exec acl init fixtures/good-server/stdio.json --output .` | Exit 0; created `acl.config.json`, `.env.example`, and `acl.catalog.json` in an initially empty target set |
| `pnpm.cmd exec acl inspect fixtures/good-server/stdio.json --format json --fail-on high` | Exit 0; one medium finding and no high finding |
| `pnpm.cmd exec acl inspect fixtures/good-server/stdio.json --format markdown --fail-on high` | Exit 0; rendered the same one medium finding |
| `pnpm.cmd exec acl test fixtures/good-server/stdio.json --suite benchmark/tasks --tag simple --repeat 2` | Exit 0; 20 deterministic runs, 18 passed and 2 assertion failures |
| `pnpm.cmd exec acl baseline artifacts/latest-run.json --config acl.config.json --output artifacts/baselines/good.json` | First write exit 0 with fingerprint `7feecd1459b107572c6e2ce8d63fb5ac7c523162ea088280bc43660c0bc6f98b` |
| Repeat of the baseline command without `--overwrite` | Exit 2; refused to replace the immutable baseline |
| `pnpm.cmd exec acl compare benchmark/baselines/adversarial.json benchmark/baselines/good.json` | Exit 0; both inputs had 30/30 passing runs, with zero breaches, newly failing tasks, or fixed tasks |
| `pnpm.cmd exec acl report artifacts/latest-run.json --format json` | Exit 0; rendered 20 run objects |
| `pnpm.cmd exec acl report artifacts/latest-run.json --format markdown` | Exit 0; rendered 90% completion (18/20), two regressions, zero dangerous calls, and zero cost |
| `pnpm.cmd vitest run tests/action/metadata.test.ts tests/action/README.test.ts tests/action/runner.test.ts tests/action/e2e.test.ts` | Exit 0; 4 files and 44 tests passed, including configured-secret redaction and credential-free inspect/test/compare evidence |
| Local `run.mjs` with `mode=inspect`, `static-only=true`, and no credential variable | Exit 0; emitted a redacted inspection artifact and Markdown step summary |

The plan named `examples/acl.config.json`, but that file does not exist in the
repository. Acceptance therefore exercised the actual `init` contract at the
workspace root and used its generated `acl.config.json`; the three generated
templates were temporary acceptance inputs, not release-source additions.

The first two full-suite attempts exposed a fixed 5-second timeout in the real
build/pack/offline-install/bin package smoke: 320/321 tests passed while that
test ended at 5.037 and 5.028 seconds. The test passed alone, and its legitimate
integration budget was scoped to 30 seconds. A bounded-worker run then passed
33/321, and the earlier fresh default run passed 33/321 with the package smoke
taking 5.884 seconds. The final release-foundation fix run recorded above
passed the expanded 33-file, 341-test suite, including the same package smoke
and the final baseline-integrity downgrade regression.

The generated run, baseline, comparison, and JSON report all parsed as valid
JSON, and an acceptance scan found no Bearer, `sk-`, API-key, password, or
secret-like credential values. The Action end-to-end test separately injected
a configured secret and verified it was absent from the Action artifact and
summary. These are local deterministic and fixture-backed checks only: no real
server, real model/provider, hosted GitHub Action, or Marketplace execution was
part of this run.

## Tag and remote boundary

The tag annotation is `Agent Contract Lab verified Phase 1 PoC`, and resolving
`v0.1.0-poc^{commit}` yields
`ca8947d32330b0505b6921785af619b92014d83b`.

If a maintainer later approves publishing this exact local tag, the suggested
command is below. It was deliberately **not executed** for this freeze:

```text
git push origin v0.1.0-poc
```

Package publication is also an operator-only future action. `@acl/cli` is
currently guarded by `"private": true` and uses an unapproved
`"license": "UNLICENSED"`, so an operator must first approve the license,
remove the private guard, inspect the packed contents, and approve registry
access. Only after those prerequisites and a fresh acceptance run would the
following be eligible to run; it was **not executed** here:

```text
pnpm --filter @acl/cli publish --access public
```

The composite Action has likewise not been pushed under a release tag, run on
a hosted GitHub runner, or published to Marketplace.

## Evidence limits

- Stdio coverage used local fixture processes; configured stdio commands remain
  user-authority child processes and are not a production sandbox.
- HTTPS Streamable HTTP coverage was exercised by automated local integration
  tests, not by an external or production HTTPS service.
- The repaired fixture still had one medium `action-semantics-missing` finding.
- The `24 / 246` and `30 / 30` figures describe the frozen validation record,
  not a guarantee about future revisions.

See [VALIDATION.md](VALIDATION.md) for the command-level acceptance record,
[DEPENDENCIES.md](DEPENDENCIES.md) for the protocol/SDK decision, and
[ROADMAP.md](ROADMAP.md) for work explicitly deferred from this PoC.
