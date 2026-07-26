# ADR-002: Freeze the Phase 1 PoC as the Phase 2 release foundation

- **Status:** Accepted
- **Date:** 2026-07-26
- **Decision scope:** Release-foundation documentation and local evidence tag

## Context

Phase 1 produced a validated local PoC at commit
`ca8947d32330b0505b6921785af619b92014d83b`. Its acceptance evidence is
deterministic and fixture-based: it includes stdio and HTTPS Streamable HTTP
coverage, 15 fixture tools, 30 tasks, 24 test files / 246 tests, 30/30
deterministic good-fixture completion, six blocked dangerous calls, zero
tokens/cost, and a `-22 ms` comparison duration delta. This evidence is useful
for freezing the local implementation but is not evidence of real-model
quality, production safety, or package readiness.

The code and lockfile baseline is MCP `2025-11-25` and
`@modelcontextprotocol/sdk` `1.29.0`. The official sources for any later
review are the [MCP specification](https://modelcontextprotocol.io/specification/2025-11-25),
[MCP Registry](https://registry.modelcontextprotocol.io/), and
[official TypeScript SDK repository](https://github.com/modelcontextprotocol/typescript-sdk).
The v2-alpha/pre-release SDK surface has not been upgraded to or validated.

## Decision

Create and retain a local annotated `v0.1.0-poc` tag pointing to the verified
commit. Freeze the compatibility baseline at MCP `2025-11-25` and
`@modelcontextprotocol/sdk` `1.29.0`; do not use v2-alpha APIs. Document the
PoC evidence and its limits separately from future roadmap work.

No remote tag push, package publication, credential use, real-model run, or
production validation is part of this decision. `git push origin v0.1.0-poc`
is only a future maintainer command after explicit approval.

## Consequences

- Documentation can cite a stable, locally verifiable commit/tag pair without
  overstating the scope of the frozen PoC.
- Future protocol/SDK changes require an explicit review and fresh adapter and
  acceptance evidence; they cannot inherit the Phase 1 claim.
- A 300-task real-server benchmark, repeated real-model evaluation, package
  publication, and production safety validation remain deferred.

See [POC validation](../../POC_VALIDATION.md),
[dependency record](../../DEPENDENCIES.md), and [roadmap](../../ROADMAP.md).
