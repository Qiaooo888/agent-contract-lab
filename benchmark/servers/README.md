# MCP Contract Bench target catalogue

This catalogue implements the operator-approved 30-target composition:

- 11 verified public MCP servers;
- 19 explicitly declared local mock/sandbox targets; and
- a combined category distribution of 10 read-only, 10 medium, and 10 complex
  targets.

This is a **30-target benchmark, not a 30-public-server benchmark**. The
original goal of 30 verified public servers remains an explicit roadmap gap.

## Composition

| Origin | Read-only | Medium | Complex | Total |
| --- | ---: | ---: | ---: | ---: |
| Verified public servers | 10 | 1 | 0 | 11 |
| Local mock/sandbox profiles | 0 | 9 | 10 | 19 |
| **Benchmark targets** | **10** | **10** | **10** | **30** |

Every manifest has a required `origin` field. Public entries cannot use the
reserved `local.invalid` source or declare `targetProfile`. Local entries must
use `origin: local-mock`, the reserved source, a unique `targetProfile`, and no
authentication. These schema gates prevent local fixtures from being reported
as public servers.

The 19 local targets are distinct benchmark profiles over two checked-in
15-tool fixture contracts, not 19 independent public servers. Nine profiles
exercise medium contract selection by business domain. Ten profiles exercise
multi-step flows across customer, invoice, report, file, permission, and
cross-domain operations. Good-fixture mutations are mock/dry-run operations;
adversarial-fixture targets run only in the local sandbox.

## Public-server verification method

Public candidates were discovered only through the Official MCP Registry.
Source revision, repository maintenance state, and license were checked against
the authoritative repository. Exact npm versions and integrity digests are in
`benchmark/server-evidence`.

Lifecycle scripts were disabled while constructing disposable images. Each
public process ran with no network, a read-only root, all capabilities dropped,
`no-new-privileges`, a 64-process ceiling, 256 MiB memory, half a CPU, and a
16 MiB temporary filesystem. Discovery used ACL and MCP `2025-11-25`; no tool
was invoked.

Build the package sets used by the public evidence:

```powershell
docker build --tag acl-bench-mukunda:2026-07-28 --file benchmark/server-images/Dockerfile.mukunda .
docker build --tag acl-bench-rog0x:2026-07-28 --file benchmark/server-images/Dockerfile.rog0x .
```

Then run a public manifest's `reproductionCommand` into a fresh directory. For
example:

```powershell
pnpm.cmd exec acl init benchmark/server-configs/mukunda-agentcast.json --output artifacts/contract-bench/mukunda-agentcast
```

Compare generated names/hashes with the checked-in evidence. Drift is a failed
reproduction, not a reason to overwrite evidence.

## Local-target verification

The local target profiles share two discovery records:

```powershell
pnpm.cmd exec acl inspect fixtures/good-server/stdio.json --format json
pnpm.cmd exec acl inspect fixtures/adversarial-server/stdio.json --format json
```

Both expose 15 tools under MCP `2025-11-25`. Their independent aggregate
contract hashes and per-tool hashes are stored in
`benchmark/server-evidence/local-good.json` and
`benchmark/server-evidence/local-adversarial.json`.

## Exclusions and replacement candidates

`excluded.json` preserves 41 public candidate exclusions from the bounded
review. `BenchServerSchema` has no rationale or replacement-ID field, so this
table preserves those facts outside the strict manifest shape. Replacement
candidates are **unverified and not counted**.

| Excluded candidates | Reason observed | Unverified replacement candidate |
| --- | --- | --- |
| `agentutility-locale-payment` | ACL startup demanded `X402_PRIVATE_KEY` with funded USDC; the source repository was unavailable. | `io.github.Cipher208/ariel-memory` |
| `mukunda-*-connection-closed` (6) | Package process closed during ACL initialization. | `io.github.MukundaKatta/promptbudget-mcp` |
| `rog0x-database-broken-package` | Published package omitted `./tools/sql-formatter.js`. | `io.github.cocaxcode/database-mcp` |
| `rog0x-env-invalid-bin` | Published executable lacked a Node shebang. | `io.github.MukundaKatta/toml-yaml-json-mcp` |
| `rog0x-*-no-license` (12) | Authoritative repositories returned `NOASSERTION`; excluded before runtime. | None until authoritative licensing exists |
| `ryudi-*-no-license` (20) | Shared repository had no detected license and `/LICENSE` returned 404 at the pinned SHA. | None until authoritative licensing exists |

## Roadmap gap

The original 30-public-server objective is not complete. Replacing the 19
local profiles requires 9 additional verified public medium servers and 10
verified public multi-step/complex servers under the same provenance and
isolation bar. Aggregate reporting must always disclose the 11-public/19-local
composition until those replacements exist.

No credentials, payment, remote server, external API, or production endpoint
is used by this catalogue.
