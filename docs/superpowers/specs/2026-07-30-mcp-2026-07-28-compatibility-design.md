# MCP 2026-07-28 Compatibility Design

## Goal

Add automatic dual-era MCP compatibility to Agent Contract Lab: retain the
frozen `2025-11-25` handshake path while supporting the stateless
`2026-07-28` protocol path. The change must not modify or reinterpret the
`v0.1.0-poc` evidence.

## Scope

The compatibility layer covers connection establishment, server capability
discovery, tool listing, tool calls, and recording the actually negotiated
protocol version. It supports both stdio and HTTPS Streamable HTTP where the
SDK supports the protocol era.

It does not implement or invoke MCP Apps, Tasks, Roots, Sampling, Logging, or
other extensions. If a discovered server advertises those capabilities, ACL may
record their presence as metadata but must not treat them as executable support.

## Connection strategy

The protocol adapter is the single compatibility boundary. Its default mode is
automatic:

1. For a connection that can speak the modern era, attempt `server/discover`
   using the `2026-07-28` protocol metadata.
2. If the server explicitly reports that the modern version is unsupported,
   reconnect through the legacy `initialize`/`initialized` handshake and
   negotiate an initialize-capable version, currently `2025-11-25`.
3. If neither path has a mutually supported protocol version, fail closed with
   an error that records the attempted protocol and the server-advertised
   versions without exposing headers, credentials, or response bodies.

Automatic fallback occurs only for a protocol-version incompatibility. TLS,
certificate, authentication, malformed response, timeout, and transport errors
never cause a downgrade attempt. HTTPS certificate verification remains enabled.

## Evidence and result model

Every inspection, test run, benchmark run, and report stores the negotiated
protocol revision and one of three connection modes: `modern-discovery`,
`legacy-initialize`, or `legacy-fallback`. The mode is factual evidence, not a
quality score. Comparisons must show protocol revisions and must not combine
results from different revisions into one protocol-equivalence conclusion.

The existing protocol-neutral tool result conversion remains the only data shape
seen by the CLI, evaluator, benchmark, and report packages. Protocol-specific
metadata is added at the adapter boundary and redacted with existing sensitive
field rules.

## Fixtures and testing

Add local fixtures for a modern stateless server and a legacy session server
with equivalent safe tools. Tests must demonstrate:

- modern discovery, tool listing, and safe tool calls;
- legacy initialize negotiation without changing existing fixture evidence;
- explicit modern-version rejection followed by auditable legacy fallback;
- no fallback after TLS, malformed-protocol, authentication, or timeout errors;
- no mutually supported version fails closed;
- tool results, protocol evidence, and redaction remain stable;
- existing benchmark and report artifacts preserve their original protocol
  boundaries.

All fixtures and tests run locally without credentials or external MCP side
effects.

## Dependency and release boundary

Upgrade the MCP TypeScript SDK only after the compatibility fixtures and tests
are ready. Record the exact SDK version, lockfile change, supported protocol
revisions, and deprecation impact in `DEPENDENCIES.md`. The frozen Phase 1 tag
continues to describe MCP `2025-11-25` and SDK `1.29.0`; the new compatibility
work is separate post-PoC evidence.

Acceptance requires lint, typecheck, build, full tests, protocol fixture tests,
and documentation checks to pass. No external server compatibility or remote
model evaluation is implied by this work; either requires separate operator
authorization.
