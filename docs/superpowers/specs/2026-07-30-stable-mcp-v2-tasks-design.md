# Current MCP v2 Beta and Tasks Lifecycle Design

## Objective

Retain the current latest MCP v2 client beta (`2.0.0-beta.5`), preserve strict
dual-protocol negotiation, and expose a complete Tasks extension lifecycle for
MCP `2026-07-28` connections. No stable TypeScript v2 client is published at
the time of this design.

## Scope

The implementation supports stdio and HTTPS Streamable HTTP only. It accepts
server-created task handles from task-enabled tool calls, retrieves task state,
submits required input, requests cancellation, and waits for terminal state.
It retains `2025-11-25` tool interoperability but never enables the deprecated
2025 experimental Tasks vocabulary.

MCP Apps, Roots, Sampling, Logging, legacy HTTP+SSE, task listing, external
task creation, production authorization, and production deployment are outside
this change.

## Architecture

`packages/protocol-adapters` remains the only MCP SDK boundary. Its connection
objects retain immutable protocol negotiation evidence and gain a task client
only when the negotiated protocol is `2026-07-28` and the server advertises
the `io.modelcontextprotocol/tasks` extension.

The task client provides the following protocol-neutral operations:

- `startTask`: call a tool with the Tasks extension opt-in and require a
  server-returned `resultType: "task"` handle.
- `getTask`: retrieve the current task state using `tasks/get`.
- `updateTask`: submit explicit caller-provided responses using `tasks/update`.
- `cancelTask`: request cooperative cancellation using `tasks/cancel`.
- `waitForTask`: poll `tasks/get` using the server-provided interval until a
  terminal state, a caller abort signal, or the caller deadline.

The TypeScript v2 SDK intentionally excludes Tasks from typed request maps.
The adapter will therefore issue custom requests validated against narrow local
Zod schemas rather than using unchecked SDK internals.

## Lifecycle and safety

Task creation is server-directed: ACL advertises Tasks only for a task-aware
tool call; it never manufactures task IDs. A task may enter `working`,
`input_required`, `completed`, `cancelled`, or `failed`.

When a task requires input, `waitForTask` returns its input requests without
replying automatically. Callers must explicitly invoke `updateTask`; ACL never
approves a request, invokes a model, or selects a root on behalf of a user.
Cancellation is cooperative: ACL records the cancellation acknowledgement and
continues to report the server's actual terminal state.

All task methods reject legacy protocol connections and absent Tasks extension
advertisement. Transport, TLS, authentication, malformed result, deadline, and
unknown task status errors fail closed. HTTP task requests include the required
task-name routing metadata; configured headers, CA handling, redaction, and
output limits remain unchanged.

## CLI and evidence

The CLI will provide task lifecycle operations for a saved or freshly returned
task handle: inspect status, submit explicit input, cancel, and wait. Commands
will require a server configuration and will emit redacted JSON evidence.

Run records will preserve task evidence as JSON-safe control data: task ID,
observed state transitions, cancellation requested/acknowledged flags, and a
redacted final result or error. Existing artifacts remain valid by keeping any
new task evidence optional.

## Verification

Local modern stdio and HTTPS fixtures cover completed, input-required, update,
cancelled, failed, deadline, malformed, and legacy-rejection paths. The suite
retains strict 2025/2026 negotiation checks and proves that no input-required
action is auto-submitted. Any real-server probe is separately operator
controlled and requires a user-supplied approved URL and local configuration.
It is limited to connection discovery and tool-capability inspection: it does
not call a remote tool, create or update a task, or request cancellation.
