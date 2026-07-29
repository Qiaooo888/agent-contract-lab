# Dependency and protocol record

## Frozen compatibility decision

The frozen Phase 1 PoC uses MCP `2025-11-25` and
`@modelcontextprotocol/sdk` `1.29.0`. The SDK is pinned as the exact `1.29.0`
specifier in the protocol-adapter and fixture-runtime package manifests, and
the lockfile resolves the same SDK version. MCP-specific types and transport
integration remain contained in `packages/protocol-adapters`.

The maintained SDK main branch's v2-alpha/pre-release API surface is not an
upgrade target for this release foundation. No v2-alpha APIs are imported or
validated. A protocol/spec/SDK review remains pending before any upgrade; an
upgrade must update the decision, exercise the adapter integration tests, and
repeat acceptance validation rather than inherit this PoC evidence.

## Official references (reference only)

These links identify the authoritative sources a future compatibility review
must consult. They were not used to make a newer compatibility claim in this
freeze.

- [MCP specification, version 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25)
- [MCP Registry](https://registry.modelcontextprotocol.io/)
- [Official MCP TypeScript SDK repository](https://github.com/modelcontextprotocol/typescript-sdk)

## Scope boundary

The recorded dependency decision supports local stdio and HTTPS Streamable
HTTP fixture coverage only. It does not establish compatibility with a future
MCP version, the v2-alpha SDK line, a registry-discovered server, legacy
HTTP+SSE, or a production deployment. See
[ADR-002](docs/adr/ADR-002-phase2-release-foundation.md) for the decision and
[POC_VALIDATION.md](POC_VALIDATION.md) for the limits of the tested evidence.

## Phase 2 release-foundation audit

Phase 2 retains the same MCP `2025-11-25` and
`@modelcontextprotocol/sdk` `1.29.0` boundary. The source-installable CLI build
uses the dependencies frozen by `pnpm-lock.yaml`; no protocol or SDK upgrade
was introduced by the six-command CLI or composite Action work.

The Action runs `corepack pnpm install --frozen-lockfile` and builds the CLI
from the checked-out source. Its local static-only acceptance path uses the
good fixture and no provider credential. This dependency audit does not cover
a hosted Action runner, Marketplace distribution, registry publication, a
real MCP server, or a real model/provider.

The 2026-07-27 frozen install audit ran with Node `v24.18.0` and pnpm
`10.15.1`; it covered all 12 workspace projects, reported the lockfile up to
date, and exited 0. Lint, typecheck, the no-emit build, and emitted CLI build
also exited 0. These are observed local results, not a guarantee for another
platform or dependency revision.

## Current-branch local MCP compatibility validation

The frozen Phase 1 record above remains unchanged. This current branch adds a
strict local-validation PoC for MCP `2025-11-25` and `2026-07-28` over stdio
and HTTPS Streamable HTTP. The legacy server SDK remains exactly
`@modelcontextprotocol/sdk` `1.29.0`; the client boundary uses the exact
`@modelcontextprotocol/client` `2.0.0-beta.5` package. The beta package is an
approved local validation exception, not a stable-SDK, production, Claude, or
external-server compatibility claim.

ACL sends a bounded `server/discover` probe before connecting. It uses the
modern path only after a valid modern discovery response and falls back to
legacy initialization only after the matching JSON-RPC `-32601` response. TLS
errors, authorization failures, timeouts, process exit, malformed JSON, and
generic HTTP failures are never fallback evidence. The v2 automatic version
negotiator is deliberately not used.

Every newly produced run records the actual protocol revision and connection
mode. `acl compare` still displays metrics from different protocol identities,
but marks them not comparable and does not issue a threshold verdict. Apps,
Tasks, Roots, Sampling, Logging, legacy HTTP+SSE, and production deployment
remain outside this PoC.
