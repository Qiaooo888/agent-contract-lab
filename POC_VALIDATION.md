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

## Tag and remote boundary

The tag annotation is `Agent Contract Lab verified Phase 1 PoC`, and resolving
`v0.1.0-poc^{commit}` yields
`ca8947d32330b0505b6921785af619b92014d83b`.

If a maintainer later approves publishing this exact local tag, the suggested
command is below. It was deliberately **not executed** for this freeze:

```text
git push origin v0.1.0-poc
```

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
