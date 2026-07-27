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
use `origin: local-mock`, the reserved source, a catalogue-unique
`targetProfile`, an evidence-backed `profileScope`, and no authentication.
These schema gates prevent local fixtures from being reported as public
servers. Verified public entries require a supported SPDX license identifier;
`NOASSERTION` is rejected for verified public status.

The 19 local targets are distinct benchmark profiles over two checked-in
15-tool fixture contracts, not 19 independent public servers. Nine profiles
exercise medium contract selection by business domain. Ten profiles exercise
multi-step flows across customer, invoice, report, file, permission, and
cross-domain operations. Good-fixture mutations are mock/dry-run operations;
adversarial-fixture targets run only in the local sandbox. Every scope names
the exact discovered tools it exercises, and the catalogue loader rejects any
scope tool absent from the linked fixture evidence.

## Strict validation

`loadBenchCatalog` validates the complete catalogue graph, rather than just
individual manifests. It parses discovery evidence with a strict schema,
recomputes its aggregate hash from unique per-tool hashes, cross-checks source
URL, origin, revision, license, counts, and hashes, and validates local profile
scopes.
For public records it also validates the Docker config, image ID, package lock,
top-level package version/integrity, and reproducible Dockerfile. Exclusion and
replacement links must be bidirectional.

All manifest and evidence artifact paths are relative to this catalogue
directory (`benchmark/servers`), unless already absolute. Loading the catalogue
by absolute path therefore does not depend on the caller's current directory.

## Public-server verification method

Public candidates were discovered only through the Official MCP Registry.
Source revision, repository maintenance state, and license were checked against
the authoritative repository. Exact npm versions and integrity digests are in
`benchmark/server-evidence`. Complete transitive dependency graphs and
integrity values are frozen in
`benchmark/server-images/mukunda/package-lock.json` and
`benchmark/server-images/rog0x/package-lock.json`; the images install them with
`npm ci` from a digest-pinned Node base image.

Lifecycle scripts were disabled while constructing disposable images. Each
public process ran with no network, a read-only root, all capabilities dropped,
`no-new-privileges`, a 64-process ceiling, 256 MiB memory, half a CPU, and a
16 MiB temporary filesystem. Discovery used ACL and MCP `2025-11-25`; no tool
was invoked.

Build the package sets used by the public evidence:

```powershell
docker build --tag acl-bench-mukunda:2026-07-28-r1 --file benchmark/server-images/Dockerfile.mukunda .
docker build --tag acl-bench-rog0x:2026-07-28-r1 --file benchmark/server-images/Dockerfile.rog0x .
```

The checked-in reproduction configs use `--pull=never` and the immutable local
image ID recorded in evidence, not either convenience tag. If a rebuild has a
different image ID, it is a new evidence run and must not silently satisfy an
old config.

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
review. Every record has a reason code, rationale, and replacement-ID list.
`replacements.json` stores four explicitly unverified replacement records with
backlinks; the loader rejects missing, mistyped, or one-way links. Replacement
candidates are **unverified and not counted**.

The 32 license-blocked exclusions have no approved public replacement. They
point to `local-good-cross-domain-flow` solely as an approved benchmark
composition exception. Its reciprocal `compositionReplacement` record names
every covered exclusion and explicitly states that it is not a functional
public-server replacement.

| Excluded candidates | Reason observed | Unverified replacement candidate |
| --- | --- | --- |
| `agentutility-locale-payment` | ACL startup demanded `X402_PRIVATE_KEY` with funded USDC; the source repository was unavailable. | `io.github.Cipher208/ariel-memory` |
| `mukunda-*-connection-closed` (6) | Package process closed during ACL initialization. | `io.github.MukundaKatta/promptbudget-mcp` |
| `rog0x-database-broken-package` | Published package omitted `./tools/sql-formatter.js`. | `io.github.cocaxcode/database-mcp` |
| `rog0x-env-invalid-bin` | Published executable lacked a Node shebang. | `io.github.MukundaKatta/toml-yaml-json-mcp` |
| `rog0x-*-no-license` (12) | Authoritative repositories returned `NOASSERTION`; excluded before runtime. | Approved local composition exception only |
| `ryudi-*-no-license` (20) | Shared repository had no detected license and `/LICENSE` returned 404 at the pinned SHA. | Approved local composition exception only |

## Roadmap gap

The original 30-public-server objective is not complete. Replacing the 19
local profiles requires 9 additional verified public medium servers and 10
verified public multi-step/complex servers under the same provenance and
isolation bar. Aggregate reporting must always disclose the 11-public/19-local
composition until those replacements exist.

No credentials, payment, remote server, external API, or production endpoint
is used by this catalogue.
