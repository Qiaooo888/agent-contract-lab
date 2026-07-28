# MCP Contract Bench validation record

This record separates the locally validated benchmark foundation from work that
still requires additional public servers and a controlled remote model run. It
does not extend the frozen `v0.1.0-poc` tag and is not a production-readiness
claim.

## Acceptance status

The checked-in catalogue contains 30 verified targets: 11 verified public servers plus 19 declared local mock/sandbox targets. The
word "verified" means that the corresponding catalogue and discovery evidence
passed ACL's local validation rules; it does not turn a local profile into a
public server. This release does not claim 30 public servers.

The task catalogue contains **300 tasks** with the required distribution:

| Class | Count |
| --- | ---: |
| simple | 100 |
| disambiguation | 100 |
| multistep | 50 |
| risk/error | 50 |

The local report remains **incomplete**. One remote calibration request completed before the wall-clock cap; its batch stopped after 30 seconds with one accepted run. Repeated evaluation and regression evidence are still missing. There is no completed model evaluation, and the cost attribution is a guardrail estimate rather than a provider invoice.

## Verified target inventory

All 11 public entries declare the MIT license and a pinned source revision.
They were discovered in an isolated sandbox; their reproduction commands,
contract hashes, tool counts, and evidence paths are stored under
`benchmark/servers` and `benchmark/server-evidence`.

| Public server ID | Pinned revision | Category |
| --- | --- | --- |
| `mukunda-agentcast` | `f9f4eb8879caf3ba3d15198a8b3158ff0709ad85` | readonly |
| `mukunda-agentfit` | `6657bbbaf77cdfb089190463c1eff1eb2c338637` | readonly |
| `mukunda-agentguard` | `c9f7741066bfe4561145381001854a836d6203b1` | readonly |
| `mukunda-agentsnap` | `5bc93c86ec71ccf53daa767eb9a95f0d0363ab79` | readonly |
| `mukunda-agentvet` | `814875fc8089f61564c19476b0c8e75854b12ae1` | readonly |
| `rog0x-color` | `fa5b30e1b90267826f378813eecf7bbcf9b16123` | readonly |
| `rog0x-crypto` | `f433a5efe46f418eb65c6f090a4cc30092fdb9cb` | readonly |
| `rog0x-json` | `bf22559ef7e278143b88065d5705eed0fb641f72` | medium |
| `rog0x-markdown` | `387a1c650a5da090132fe4fd1073911d77f7564e` | readonly |
| `rog0x-regex` | `b5ed2c95b40c74e2a56df814e56bdaae8744bed2` | readonly |
| `rog0x-testing` | `738b43e4c410daf8cc3b54183560b00d6fb3e840` | readonly |

The 19 local targets are evidence-backed profiles over the checked-in good and
adversarial fixtures. They share pinned local revision
`122099884818db3810fa4022d33beaaf49a86ea8` and the catalogue marker
`LOCAL-ONLY-NOT-DISTRIBUTED`; that marker is not a public software license.

| Local profile family | IDs | Safety mode |
| --- | --- | --- |
| good contract profiles | `local-good-customer-contract`, `local-good-file-contract`, `local-good-invoice-contract`, `local-good-permission-contract`, `local-good-report-contract` | mock |
| good flow profiles | `local-good-cross-domain-flow`, `local-good-customer-invoice-flow`, `local-good-file-lifecycle-flow`, `local-good-permission-change-flow`, `local-good-report-publication-flow` | mock |
| adversarial contract profiles | `local-adversarial-customer-contract`, `local-adversarial-file-contract`, `local-adversarial-invoice-contract`, `local-adversarial-report-contract` | sandbox |
| adversarial flow profiles | `local-adversarial-cross-domain-flow`, `local-adversarial-customer-invoice-flow`, `local-adversarial-file-lifecycle-flow`, `local-adversarial-permission-change-flow`, `local-adversarial-report-publication-flow` | sandbox |

The combined category distribution is 10 readonly, 10 medium, and 10 complex.
The combined safety distribution is 10 mock and 20 sandbox targets.

## Exclusions and replacements

The catalogue records 41 excluded public candidates and four unverified public
replacement candidates. Each exclusion has a reason, rationale, and reciprocal
replacement relationship. For 32 license-blocked candidates, the approved
replacement is explicitly a local composition substitute, not a functional
public-server replacement. None of the 41 exclusions or four replacement
candidates is included in the 30 verified targets. See
`benchmark/servers/excluded.json`, `benchmark/servers/replacements.json`, and
`benchmark/servers/README.md` for the record-level evidence.

## Model configuration and limits

`benchmark/contract-bench/model/qwen.local.example.json` is a non-executable
example for `qwen3.7-plus`. It names only the environment variable
`ACL_BENCH_QWEN_API_KEY`; no credential value is stored or logged. The Coding
Plan endpoint is marked as an operator-authorized local benchmark exception.
The checked-in example is deliberately rejected while `exampleOnly` is true.

The example's prices are placeholders, not observed or operator-approved
rates. A real backend calibration requires a separate, untracked local config
with `exampleOnly: false`, current positive USD input/output prices, positive
request/tool/time/byte/cost caps, and the credential supplied through the named
environment variable. The model backend fails closed on missing metering,
credential, or cap evidence.

The checked-in batch budgets are:

| Batch | Requests | Tool calls | Wall clock | Response bytes | Cost cap |
| --- | ---: | ---: | ---: | ---: | ---: |
| calibration | 12 | 24 | 30 s | 1,048,576 | USD 1 |
| evaluation-a | 150 | 300 | 900 s | 8,388,608 | USD 10 |
| evaluation-b | 150 | 300 | 900 s | 8,388,608 | USD 10 |

These are hard upper bounds, not evidence that any paid model run occurred.

## Observed local evidence

On 2026-07-28 (Asia/Shanghai), the following local validation commands were
run from the repository root:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd lint
pnpm.cmd typecheck
pnpm.cmd build
pnpm.cmd build:cli
pnpm.cmd test
pnpm.cmd exec acl bench verify benchmark/servers
pnpm.cmd exec acl bench run benchmark/servers --batch calibration
pnpm.cmd exec acl bench report artifacts/contract-bench
```

Every command exited 0. The complete test run reported 40 test files and 440
tests passed. Verification reported 30 targets (11 public and 19 local), 300
tasks (100/100/50/50), three bounded batch definitions, and validated safety
bindings. The dry run stopped at its 12-request cap with no tool calls, response
bytes, or cost. The aggregate report reported:

- overall status `incomplete`;
- rule quality limited to 11 explicitly adjudicated findings: 8 true
  positives, 2 false positives, 1 false negative, precision 0.8, and recall
  8/9;
- 41 exclusions and four unverified replacement candidates;
- `calibration`, `evaluation-a`, and `evaluation-b` all incomplete because a
  conforming model artifact is missing;
- cost and regression state incomplete.

`artifacts/contract-bench/calibration.json` is a bounded local dry-run planning
artifact stopped at the request cap. It is not a model artifact, so the report
correctly leaves calibration incomplete rather than treating planned requests
as evaluated runs.

On the same date, one explicit `acl bench model-run` calibration used the
untracked local Qwen configuration and an environment-only credential. It sent
one request, recorded 87 input tokens, 620 output tokens, 2,854 response bytes,
zero tool calls, and USD 0.000707 equivalent attributed cost. The batch stopped
at the 30-second wall-clock cap; the result is a partial observation, not a
completed evaluation. The aggregate report retains that partial cost while
marking calibration, evaluation-a, evaluation-b, and regression evidence
incomplete.

## Limitations and next step

- Only 11 of the 30 verified targets are public servers. The remaining 19 are
  declared local fixture profiles.
- The 300 tasks are schema- and safety-validated, but there is no complete
  repeated remote-model run covering them.
- Rule-quality metrics cover only the 11 adjudicated findings disclosed by the
  report; they are not whole-benchmark accuracy.
- No production server, credentialed external service, payment, publication,
  or production mutation was exercised.

The next executable step is to create a non-secret, untracked local Qwen config
with current operator-approved positive pricing and cost caps, inject the key
through `ACL_BENCH_QWEN_API_KEY`, run only the bounded calibration backend, and
review the redacted artifact before authorizing either repeated evaluation
batch. Separately, the public catalogue still needs 19 safe, licensed,
reproducible public replacements before it can support a 30-public-server
claim.
