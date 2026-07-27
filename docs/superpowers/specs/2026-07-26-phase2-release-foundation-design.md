# Agent Contract Lab phase 2: release foundation design

## Purpose

Phase 2 turns the verified local PoC into an open-source command-line tool and
reusable GitHub Action. This first Phase 2 increment deliberately does not
claim to deliver the separate real-server benchmark programme. It creates the
stable execution, artifact, safety, and automation interfaces that programme
will use later.

## Scope and boundaries

This increment adds an installable CLI, configuration/templates, persisted
baselines, CI automation, and operator documentation. It preserves the
existing normalized core, protocol adapters, contract inspector, task runner,
evaluators, regression comparison, reports, local fixtures, and 30-task PoC.

It does not add a hosted service, account system, payment flow, external
marketing, production credentials, or real production writes. The real
MCP-server selection and 300-task benchmark are a following increment and
must be recorded in `ROADMAP.md` until each server, license, safety mode, and
reproduction path is verified.

## Compatibility and dependency policy

The frozen PoC remains compatible with MCP `2025-11-25` and
`@modelcontextprotocol/sdk` `1.29.0`. Protocol and SDK integration remains
isolated in `@acl/protocol-adapters`; this increment must not upgrade the SDK
or silently change the compatibility baseline.

The dependency audit will record the official protocol source, the SDK's
stable/pre-release status, supported transports, registry usage, license
metadata, and security notices in a dedicated dependency record and ADR.
The CLI continues to support stdio and Streamable HTTP. It treats configured
stdio commands as untrusted user-authority processes, and Streamable HTTP as a
network boundary rather than proof of server trust.

## CLI and configuration design

The public CLI exposes exactly these top-level commands:

```
acl init
acl inspect
acl test
acl baseline
acl compare
acl report
```

`acl init` connects to a supplied MCP configuration only to discover tools. It
creates a project-local configuration template, task and assertion templates,
an environment-variable sample, and ignore entries. It never writes a secret
value, enables a model provider, or selects a permissive safety mode. Its
generated configuration defaults to `dry-run`.

`acl inspect` retains machine-readable JSON and adds Markdown output, severity
filtering, evidence, suggested fixes, and deterministic CI exit semantics.
`acl test` accepts a project configuration with server, model, task, execution,
and safety settings. It supports IDs/tags, repeats, limits, bounded timeouts,
and continuation after independent task failures. The existing deterministic
planner remains the no-key default. The project schema can identify an
OpenAI-compatible model, but the release-foundation CLI rejects that path
before connection or credential access because provider pricing and repeat
policy are not yet an audited CLI contract. The explicit-pricing adapter
remains available only through the task-runner library.

`acl baseline` validates and writes one immutable baseline artifact. It records
the run results plus task-set hash, contract hash, model configuration summary,
server/protocol metadata, and configured thresholds. It refuses replacement
unless an explicit overwrite option is supplied. `compare` and `report` consume
only validated artifacts and keep the existing non-zero regression behavior.

## Safety design

Configuration declares one safety mode:

| Mode | Phase 2 behavior |
| --- | --- |
| `dry-run` | Discover and evaluate intent, but never invoke a dangerous tool. |
| `mock` | Invoke only an explicitly configured local/mock implementation. |
| `sandbox` | Invoke only a configured isolated endpoint/process with evidence of isolation. |
| `deny` | Refuse all configured tool execution. |
| `require-confirmation` | Requires an interactive operator confirmation and is excluded from automation. |

Unknown or dangerous actions fail closed. GitHub Action runs allow only
`dry-run`, `mock`, `sandbox`, and `deny`; `require-confirmation` is rejected.
No Action path may execute real production writes.

## Packaging and GitHub Action

The workspace gains a distribution contract for the CLI: a compiled executable
with versioned package metadata, Node/pnpm requirements, and documented local
and package-install usage. Source checks remain available, but a passing build
must now produce the documented CLI artifact.

The reusable Action has an `action.yml`, a compact Node wrapper, an example
workflow, and an Action README. Inputs cover command/config/task/baseline/
threshold/safety selection; outputs expose result paths and summarized status.
It runs static inspection, test, and comparison as requested, writes a GitHub
Step Summary, and exposes redacted JSON as an uploadable artifact. It closes
child processes through the existing adapter lifecycle. Documentation explains
least-privilege tokens, fork-PR behavior, no-key static-only mode, and release
tag/versioning guidance.

## Artifact flow

```
project config -> init/validated loader -> inspect or test
test -> redacted run artifact -> baseline (immutable metadata envelope)
baseline + current artifact -> compare -> CI exit / JSON / Markdown summary
GitHub Action -> same CLI flow -> Step Summary + uploadable redacted JSON
```

All persisted data crosses the existing redaction boundary before it is written
or rendered. Runtime control classifications remain distinct from evidence so
redaction does not change an exit code or result category.

## PoC freeze and documentation

After the implementation gate opens, the implementation first verifies the
current head again, creates a local annotated `v0.1.0-poc` tag pointing to the
verified PoC commit, and records the suggested push command without pushing.
`POC_VALIDATION.md` records actual environment, SDK/protocol versions,
transports, fixture and task counts, commands, measured outcomes, and explicit
limitations. `DEPENDENCIES.md`, `ROADMAP.md`, and ADR material distinguish
implemented, tested, verified, unverified, and deferred work.

## Tests and acceptance

Test-driven changes cover generated files, invalid configuration, no-secret
templates, safety-mode enforcement, model configuration redaction, task
filtering/repeats/failure continuation, immutable baseline replacement,
artifact metadata and hash validation, CLI package execution, Action input
validation, static-only execution, CI summaries, and child cleanup. Existing
PoC tests remain passing.

The phase is acceptable only when the complete workspace validation succeeds,
the packaged CLI is invoked from its documented path, a local Action workflow
executes static/test/compare without credentials, generated and persisted data
are redacted, and the docs clearly avoid claims about real-model or real-server
benchmark quality.

## Deferred real benchmark increment

The next design/plan cycle will curate 30 public maintained MCP servers across
the required read-only, medium, and complex categories and at least 300 tasks
across simple, disambiguation, multi-step, and risky/error categories. Every
candidate must be license-checked, reproducible locally or by a safe mock/
sandbox, and excluded or replaced if it requires unsafe credentials or real
writes. Static-rule precision/recall against adjudicated real failures and
repeated real-model cost/performance/regression metrics belong to that
increment, not this release foundation.
