# Agent Contract Lab CLI

`acl` inspects MCP tool contracts, runs deterministic local benchmarks, and
compares or renders saved run evidence. It is intended for local fixture and
development environments, not as a production control plane.

## Install from source

From the Agent Contract Lab workspace root, using Node.js 22 or newer and the
pnpm version pinned by the repository:

```bash
pnpm install --frozen-lockfile
pnpm build:cli
pnpm exec acl --help
```

The build emits a self-contained JavaScript command at `dist/index.js`. The
installed package exposes it as `acl` and does not require `tsx` at runtime.

## Commands

```text
acl init <server-config> --output <directory>
acl inspect <server-config>
acl probe <server-config>
acl test [<server-config>] [--config <project-config>] [--suite <directory>]
acl baseline <run-result> --config <project-config> --output <path>
acl compare <baseline> <current>
acl report <run-result> --format <json|markdown>
acl task start <tool> --server <server-config> [--args <json>]
acl task inspect <server-issued-task-id> --server <server-config>
acl task input <server-issued-task-id> --server <server-config> --responses <json>
acl task cancel <server-issued-task-id> --server <server-config>
acl task wait <server-issued-task-id> --server <server-config> [--deadline <milliseconds>]
```

See the repository root README for configuration, safety, exit-code, and
compatibility details.

The release-foundation CLI is deterministic-only and rejects
`openai-compatible` project configurations until provider pricing and repeat
policy have an audited CLI contract. The task-runner library adapter remains
available to callers that supply those policies explicitly.

`acl probe <server-config>` is the read-only operator probe: it performs only
protocol discovery and `tools/list`, then emits the negotiated protocol,
connection mode, Tasks-extension advertisement, and redacted tool-list
evidence. It never invokes a tool or sends any Tasks request.

## MCP beta and Tasks

The current client is `@modelcontextprotocol/client` `2.0.0-beta.5`; it is a
beta dependency, not a stable v2 release. `acl task` is available only after a
valid `2026-07-28` `server/discover` response advertises the
`io.modelcontextprotocol/tasks` extension. The legacy `2025-11-25` path has no
Tasks support and returns a redacted invalid-input error instead of guessing.

Use a server-issued task id with `inspect` or `wait` for read-only state
evidence. `start` invokes a server tool, `input` issues `tasks/update`, and
`cancel` issues `tasks/cancel`; these mutating operations require explicit
operator authorization. See the root README for the supported-protocol matrix
and the operator-supplied discovery/capability-only real-server probe.

## License

This package is UNLICENSED. See `LICENSE` in this package for the applicable
notice.
