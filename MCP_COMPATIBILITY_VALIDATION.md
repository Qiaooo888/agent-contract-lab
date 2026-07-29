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
| serial full Vitest run before the final HTTPS test | 44 files, 510 of 511 tests passed; one package-build test timed out |

The one remaining full-suite failure is the existing package-build test, which
invokes the PATH-provided global `pnpm.cmd`. In this environment it is pnpm 11
while the project requires pnpm 10.15.1; direct Corepack invocation also
reported a registry-signature verification failure while trying to switch
versions. The source lint, typecheck, local bundle, protocol tests, and all
other full-suite tests above completed. This record therefore does not claim a
complete package-install acceptance run.

## Exclusions

No public or production MCP server, remote model, account credential, Claude
integration, MCP Apps, Tasks, Roots, Sampling, Logging, or legacy HTTP+SSE
endpoint was exercised. Automatic v2 version negotiation was not used.
