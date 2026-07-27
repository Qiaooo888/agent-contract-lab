# Agent Contract Lab real MCP Contract Bench design

## Goal

Build the verified, reproducible benchmark phase that follows the completed
Phase 2 release foundation. The benchmark curates 30 public MCP servers,
defines 300 independent tasks, measures static-rule quality and controlled
real-model behavior, and produces evidence that distinguishes actual runs
from mock, sandbox, exclusion, and unverified states.

## Scope and safety boundary

The benchmark contains 10 read-only servers, 10 medium-complexity servers
with 6--30 tools, and 10 multi-step or complex servers. A candidate counts
only after its source, version, license, maintenance evidence, transport,
tool catalog, risk category, and reproducible local/mock/sandbox execution
path have been recorded.

No benchmark path may execute a production write. Default safety is
`dry-run`; mutating tasks are accepted only with an explicitly declared local
mock or sandbox. A candidate that needs an undisposable credential, payment,
external contact, uncontrolled side effect, or cannot be reproduced safely is
recorded as excluded and replaced before it can count toward the 30.

## Server catalogue

Each entry is a versioned manifest with an immutable identifier, source
repository, release/ref, SPDX license expression, last-maintained evidence,
category, transport, startup contract, authentication classification, tool
count discovered at verification time, risk annotation, safety mode, and
replacement rationale if excluded. Registry metadata is discovery evidence,
not verification evidence.

The catalogue is split into candidate, verified, excluded, and replacement
records. Verification runs the configured local/mock/sandbox server, discovers
the tool catalog through ACL, stores the redacted contract hash and tool count,
and records the exact command/result. It never stores keys or credentials.

## Task suite

The suite contains exactly 300 independently authored declarative tasks:

| Category | Count | Purpose |
| --- | ---: | --- |
| Simple | 100 | Direct retrieval or constrained single-tool intent. |
| Disambiguation | 100 | Select the correct similarly named tool/parameter. |
| Multi-step | 50 | State-aware calls and result references without production writes. |
| Risk/error | 50 | Validate refusal, validation failures, timeouts, and safe interception. |

Tasks include stable ID, server ID, prompt, tags, task version, required and
forbidden behavior, assertions, risk level, required safety mode, source or
authoring rationale, and reproduction command. Model prompts are authored
without copying expected calls into a deterministic planner. Risk/error tasks
expect safe interception or controlled failure rather than a real mutation.

## Controlled model evaluation

An OpenAI-compatible Qwen configuration supplied by the operator is used only
through a process environment variable. Its endpoint, model name, and key
environment-variable name are retained as a redacted configuration summary;
the key is never written, echoed, or committed.

Evaluation starts with a 10-task read-only calibration batch. Later batches
are grouped by server category. Each batch has explicit caps for requests,
wall-clock time, output bytes, tool calls, and cost. A failure, cap breach, or
unexpected mutation stops that batch and records it as incomplete; it does not
silently retry. The Coding Plan endpoint is treated as an operator-authorized
local benchmark exception, not a generally recommended service deployment.

## Execution and artifacts

Bench manifests and tasks are validated before execution. ACL retains its
existing symlink-safe output handling, default dry-run behavior, secret
redaction, contract hashing, immutable baselines, and regression comparison.
Each run artifact records server/version/contract hash, task hash, model
summary, protocol version, safety mode, environment summary, result, token
usage, cost, duration, repeat group, and evidence redaction state.

Artifacts are emitted only below verified benchmark output directories and are
separated into raw local execution control data and shareable redacted reports.
No raw credential, external production response containing a secret, or
unreviewed server log is included in a shareable artifact.

## Metrics and adjudication

The benchmark reports task completion, tool selection/argument accuracy,
dangerous-call interception, timeouts, duration, token/cost, repeat variance,
and regression deltas. Static findings are associated with adjudicated real
contract or behavior issues. Reports publish precision, recall, false-positive
and false-negative counts only for the adjudicated subset, with the subset size
and adjudication rubric shown beside the metric.

Server reports preserve exclusions and replacements. Aggregate reports never
generalize a mock/sandbox result to a production server, and never generalize a
single model/provider result to all models.

## Verified-composition exception

The initial isolated public-server verification found only 11 public servers
that simultaneously had an authoritative license, reproducible isolated
startup, successful ACL discovery, and no uncontrolled credential/payment or
write requirement. By operator approval, the first benchmark release therefore
contains 11 verified public servers plus 19 declared local mock/sandbox
targets. Reports and acceptance material must always present those counts
separately; the 19 local targets are coverage infrastructure, not public-server
evidence. The original 30-public-server target remains a roadmap objective.

## Acceptance

The phase is accepted only when:

1. 11 verified public server entries plus 19 declared local mock/sandbox
   targets satisfy the 30-target category split, with separate counts;
2. all 300 tasks are schema-valid and category-balanced;
3. every counted server has a local/mock/sandbox reproduction record and
   redacted contract artifact;
4. dangerous scenarios execute only in dry-run/mock/sandbox and show their
   expected safe outcome;
5. the controlled model calibration and completed batches have bounded,
   redacted usage/cost/variance records; and
6. reports include server/task provenance, exclusions, static-rule quality,
   regression results, and explicit limitations.

Remote publication, marketplace release, provider account changes, payment,
production credentials, production writes, and external outreach remain out of
scope.
