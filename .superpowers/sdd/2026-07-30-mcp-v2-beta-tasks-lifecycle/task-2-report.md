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

## Review fix round 1

### Findings addressed

- P1: task aborts and local request timeouts now abort a per-request `AbortController` passed through public `Transport.send({ requestSignal })`. `onRequestStreamEnd` settles streams that end without a result, and every reserved `acl-task:*` response remains adapter-owned after local settlement so late replies never reach `Client`.
- P2: stdio and HTTP now wrap the concrete SDK transport before `Client.connect`. The concrete transport has one callback owner, the wrapper; `Client` exclusively owns the wrapper callbacks. No connected `Client` callback is replaced or snapshotted.
- `ProtocolAdapter.close` synchronously drains the task requester before closing the connection. Each drained request removes correlation/listeners/timers and aborts its underlying per-request stream.

### Failure evidence

- The new real HTTPS/SSE test failed against the reviewed implementation after the caller promise aborted because the fixture never observed the underlying `https-stream-abort` response stream close.
- A late-response mutation that only consumed currently pending IDs failed the real stdio test with the SDK error `Received a response for an unknown message ID` for `acl-task:1`; restoring reserved-namespace ownership removed the error while ordinary `listTools` traffic continued.
- The slow-close stdio fixture verifies pending task work settles within 100 ms, before its transport process completes the delayed shutdown.

### Integration coverage

- Real HTTPS verifies caller abort and local timeout cancel in-flight POST/SSE streams, ordinary SDK discovery succeeds while a task stream is active, and adapter close cancels/drains a pending task stream.
- Real child-process stdio verifies late reserved replies are consumed without SDK protocol errors, ordinary SDK list traffic continues on the same connection, and adapter close drains pending work before transport shutdown.
- Existing strict negotiation, Zod validation, server-issued IDs, explicit input updates, `MCP-Name` routing, and redacted errors remain covered.

### Final verification

- Focused stdio/HTTP suite: 27/27 passed.
- Adapter suite: 50/50 passed.
- TypeScript project typecheck passed.
- Targeted ESLint passed.
- Full repository suite: 46 files, 526/526 tests passed. An initial parallel run had one unrelated 5-second CLI timing failure; that exact test passed alone in 3.0 seconds and the clean full rerun passed.
