# Task 2 report: Tasks lifecycle adapter

## Status

Complete.

## Commits

- `f4a30e8` — `feat(adapters): add modern Tasks lifecycle client`
- Report commit: this follow-up commit.

## Dependency decision

No dependency changes were required. The workspace already directly depends on `@modelcontextprotocol/client` and `zod`. The beta SDK's exported task types describe the deprecated 2025 task shape rather than the negotiated 2026-07-28 extension, so the adapter owns strict local schemas for the modern wire contract.

## Implementation

- Added a public `TaskClient` with `startTask`, `getTask`, `updateTask`, `cancelTask`, and bounded `waitForTask` operations.
- Exposed task schemas and types for handles, states, input requests/responses, errors, and operation results.
- Gates Tasks exactly on protocol version `2026-07-28` plus advertised `io.modelcontextprotocol/tasks`; legacy and missing-extension connections expose no task client.
- Strictly validates custom request parameters and every server response, never fabricates task IDs, never performs implicit input updates, and emits fixed non-secret local errors.
- Supplies required per-request 2026 capability metadata and Streamable HTTP `MCP-Name` routing metadata without adding routing fields to business parameters.
- Updated stdio and HTTP integration fixtures/tests to consume the production API and prove the routing contract.

## SDK compatibility seam

`@modelcontextprotocol/client@2.0.0-beta.5` rejects `tasks/*` through its public typed request path as deleted methods and rejects `resultType: "task"` in the modern result codec. The implementation therefore uses the SDK's public `Transport` send/message surface as a narrow compatibility lane, with adapter-owned JSON-RPC correlation, strict Zod decoding, bounded timers, and no private SDK access. This seam should be retired once the SDK ships native 2026 Tasks support.

## TDD and verification

RED:

- Focused integration command initially produced 7 failures and 16 passes because `adapter.tasks` was not implemented.

GREEN:

- Focused stdio/HTTP lifecycle suite: 23/23 tests passed.
- Full adapter suite: 46/46 tests passed.
- Full repository suite: 46 files, 522/522 tests passed.
- TypeScript project typecheck passed.
- Targeted ESLint passed.
- `git diff --check` passed.

## Concerns

The only material concern is the temporary public-transport compatibility lane required by the current beta SDK. Late responses after a local request timeout are safely ignored by the adapter correlation layer, but the implementation should be simplified when the SDK's typed protocol registry supports the final Tasks extension.
