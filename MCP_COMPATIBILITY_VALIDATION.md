# MCP dual-compatibility local validation

## Scope and dependency boundary

This record covers the current `feat/agent-contract-lab` branch only. The
historical `v0.1.0-poc` evidence remains frozen at MCP `2025-11-25` and
`@modelcontextprotocol/sdk` `1.29.0`.

The current local PoC uses `@modelcontextprotocol/client` `2.0.0-beta.5` with
the legacy server SDK `1.29.0`. The client package is beta-only and this is
not a production, Claude, Anthropic, or external-server compatibility claim.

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

## Commands and observed results

| Command | Observed result |
| --- | --- |
| `node_modules/.bin/eslint.cmd .` | Exit 0 |
| `node_modules/.bin/tsc.cmd --build --pretty false` | Exit 0 |
| local TypeScript/esbuild CLI bundle command | Exit 0; `apps/cli/dist/index.js` emitted |
| `node_modules/.bin/vitest.cmd run tests/adapters/strict-http-probe.test.ts tests/adapters/http.integration.test.ts` | 2 files, 6 tests passed |
| `node_modules/.bin/vitest.cmd run tests/fixtures/catalog.test.ts tests/adapters/stdio.integration.test.ts` | 2 files, 16 tests passed |
| serial full Vitest run with an ephemeral pnpm 10.15.1 PATH wrapper | 46 files, 513 tests passed |

The PATH-provided global `pnpm.cmd` is pnpm 11 while this project requires
10.15.1. For the final offline package-build and full-suite check, the test
process alone placed a temporary wrapper for the locally cached pnpm 10.15.1
ahead of PATH; no global shim, dependency, or project configuration was
modified. This permits a complete package-install acceptance run on the locked
local dependency set.

## Exclusions

No public or production MCP server, remote model, account credential, Claude
integration, MCP Apps, Tasks, Roots, Sampling, Logging, or legacy HTTP+SSE
endpoint was exercised. Automatic v2 version negotiation was not used.
