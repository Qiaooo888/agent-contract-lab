# Decisions

## D-001: MCP v1 SDK and protocol baseline

- **Decision:** Use `@modelcontextprotocol/sdk` 1.29.0 through its supported
  v1 APIs and record MCP `2025-11-25` as the compatibility baseline.
- **Reason:** The project needs a stable implementation surface. Protocol
  details stay isolated in `packages/protocol-adapters` so the normalized core
  is not coupled to SDK request/response types. This includes tool-call
  results: the adapter validates `CallToolResult` envelopes, treats
  `structuredContent` as authoritative across legal empty and multimodal
  content, rejects a single conflicting JSON-object mirror, and exposes only
  protocol-neutral JSON downstream while preserving non-structured content.
- **Review:** The `2026-07-28` protocol review is pending and unverified as of
  the 2026-07-26 acceptance run. No compatibility claim is made for it.

## D-002: Deterministic CLI acceptance

- **Decision:** `acl test` uses task-declared deterministic plans for the
  version 0.1.0 CLI workflow.
- **Reason:** Offline CI must be repeatable, bounded, and free of provider
  credentials and charges.
- **Consequence:** The acceptance run verifies tool transport, execution,
  evaluation, safety blocking, persistence, comparison, and reporting. It does
  not verify model sensitivity to contract quality.

## D-003: Provider-neutral runner with opt-in model integration

- **Decision:** Keep `ModelAdapter` independent of providers and offer an
  OpenAI-compatible adapter as a library interface rather than a CLI option.
- **Reason:** Provider calls require explicit credentials, pricing, cost caps,
  timeouts, and repeat policy. Keeping that choice outside the default CLI
  avoids accidental network or spend.

## D-004: Dangerous actions fail closed

- **Decision:** Block real dangerous tool calls. Permit simulation only for a
  trusted local fixture capability that can prove cancellation/closure and
  unchanged state.
- **Reason:** Benchmark evidence is not worth an uncontrolled side effect.

## D-005: Local JSON artifacts and opt-in regression policy

- **Decision:** Persist run evidence as local JSON. Apply comparison thresholds
  only when an input artifact explicitly configures them.
- **Reason:** This keeps the PoC inspectable and prevents the tool from
  inventing organization-specific pass/fail policy.

## D-006: Phase 1 source execution (superseded packaging boundary)

- **Phase 1 decision:** Execute the CLI's TypeScript source with `tsx`; use
  TypeScript project builds with `noEmit` as the build gate. A publish/install
  packaging contract was outside the frozen local PoC.
- **Superseded by Phase 2:** `pnpm build` remains the no-emit typecheck gate,
  while `pnpm build:cli` now emits the source-installable private CLI and its
  `acl` bin. This does not authorize registry publication or claim a published
  package.

## D-007: Trusted control data and sanitized evidence are separate

- **Decision:** Derive runtime classification and exit status from the original
  evaluated `RunResult`. Persist and render a run-aware sanitized copy that
  preserves identifiers, classifications, tool metadata, assertion categories,
  and other control fields while redacting evidence-bearing data.
- **Reason:** Redaction is an output-boundary concern and must not alter control
  flow or corrupt the semantic meaning of a result artifact.
- **Consequence:** Control fields are not secret-bearing surfaces. Operators
  must not place credentials in identifiers, tool names, reasons, or failure
  categories because those values intentionally remain intact.
