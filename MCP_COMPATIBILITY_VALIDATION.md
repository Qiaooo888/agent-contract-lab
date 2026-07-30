# MCP dual-compatibility local validation

## Scope and dependency boundary

This record covers the current `feat/agent-contract-lab` branch only. The
historical `v0.1.0-poc` evidence remains frozen at MCP `2025-11-25` and
`@modelcontextprotocol/sdk` `1.29.0`.

The current local PoC uses `@modelcontextprotocol/client` `2.0.0-beta.5` with
the legacy server SDK `1.29.0`. The client package is beta-only and this is
not a production, Claude, Anthropic, or external-server compatibility claim.

This is specifically `@modelcontextprotocol/client` `2.0.0-beta.5`, not a
stable MCP v2 client or evidence that a stable v2 release exists. The retained
server SDK is `@modelcontextprotocol/sdk` `1.29.0`.

## Verified local fixture scenarios

| Transport | Scenario | Observed result |
| --- | --- | --- |
| stdio | `2026-07-28` `server/discover` | Connected with `modern-discovery` |
| stdio | explicit matching JSON-RPC `-32601` | Connected with `legacy-fallback` and negotiated `2025-11-25` |
| stdio | malformed response, timeout, silent process, or exit | Failed closed; no legacy retry |
| HTTPS Streamable HTTP | `2026-07-28` discovery and `tools/list` | Connected with `modern-discovery` |
| HTTPS Streamable HTTP | explicit matching JSON-RPC `-32601` | Connected with `legacy-fallback` |
| HTTPS Streamable HTTP | untrusted certificate or HTTP 400 discovery response | Failed closed; no legacy retry |

New run artifacts record `protocolVersion` and `protocolConnectionMode`.
`acl compare` displays mixed protocol identities but marks them not comparable;
it does not issue a regression threshold verdict. This is not
protocol-equivalence evidence.

## Tasks capability matrix and safe operator procedure

| Protocol path | Tasks availability | Permitted real-server probe action |
| --- | --- | --- |
| `2025-11-25` legacy fallback | Not supported | None beyond the bounded discovery outcome |
| `2026-07-28` modern discovery without `io.modelcontextprotocol/tasks` | Not supported | Discovery and tool capability inspection only |
| `2026-07-28` modern discovery with `io.modelcontextprotocol/tasks` | Available to the explicit task CLI | Discovery and tool capability inspection only for this procedure |

No public or production MCP server was used. If an operator supplies an
approved URL and non-secret local configuration, the only proposed real-server
probe is the read-only evidence command:

```bash
acl probe <operator-supplied-server-config.json>
```

The placeholder must be replaced by the operator; it is not an instruction to
contact any server. For HTTPS, the operator config supplies an approved
`https://…` URL and credentials are injected outside version control. The
probe is limited to discovery and tool-capability inspection. It performs no
MCP tool call and must not run `acl task start`, `acl task input`, or `acl task
cancel`; it therefore makes no task update or cancellation request. A Tasks
advertisement is capability evidence only, not authorization to operate a
task. Its redacted JSON evidence records the negotiated protocol version,
protocol connection mode, and whether modern discovery returned an
`io.modelcontextprotocol/tasks` advertisement, alongside the normalized tool
list.

The operator checklist and evidence template are documented in
[`docs/operations/real-mcp-tasks-probe.md`](docs/operations/real-mcp-tasks-probe.md).

## Commands and observed results

| Command | Observed result |
| --- | --- |
| `pnpm build` | Exit 0 |
| `pnpm test` | 47 files, 542 tests passed |
| `pnpm typecheck` | Exit 0 |
| `pnpm lint` | Exit 0 |
| `pnpm exec vitest run tests/cli/tasks.test.ts tests/cli/help.test.ts` | 2 files, 22 tests passed |

The PATH-provided global `pnpm.cmd` is pnpm 11 while this project requires
10.15.1. For the final offline package-build and full-suite check, the test
process alone placed a temporary wrapper for the locally cached pnpm 10.15.1
ahead of PATH; no global shim, dependency, or project configuration was
modified. This permits a complete package-install acceptance run on the locked
local dependency set.

## Exclusions

No public or production MCP server, remote model, account credential, Claude
integration, MCP Apps, Roots, Sampling, Logging, or legacy HTTP+SSE endpoint
was exercised. Tasks lifecycle evidence came only from controlled local stdio
and HTTPS fixtures; no real-server tool call, task update, or cancellation was
made. Automatic v2 version negotiation was not used.
