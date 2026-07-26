# Agent Contract Lab Phase 1 Design

## Purpose and scope

Agent Contract Lab (ACL) is an open-source command-line proof of concept for
measuring whether an MCP server's tool-contract changes affect tool selection,
argument construction, task completion, cost, and unsafe calls. It is not a
SaaS product and contains no accounts, billing, multi-tenancy, cloud control
plane, or production-environment connection defaults.

Phase 1 delivers a runnable local benchmark with a static contract inspector,
two MCP transports, deterministic and real-model runner adapters, a regression
comparator, JSON/Markdown reporting, fixtures, and automated tests.

## Compatibility decisions

The protocol compatibility baseline is MCP `2025-11-25`. The official
TypeScript SDK's main branch is v2 pre-alpha at the time of this design, so the
implementation will use supported v1.x APIs only. `2026-07-28` is after this
document's date; its formal specification and change log are therefore not yet
available. `VALIDATION.md` will record this and must be updated before any
protocol upgrade.

MCP-specific request, response, and transport details are confined to
`packages/protocol-adapters`. All other packages consume normalized entities,
not SDK types or protocol-version-specific structures.

## Workspace structure

```text
agent-contract-lab/
  apps/cli/                         Command-line entry point
  packages/core/                    Normalized models, hashing, utilities
  packages/protocol-adapters/       stdio and Streamable HTTP MCP adapters
  packages/contract-inspector/      Static contract rules and findings
  packages/task-runner/             Model abstraction, execution, safety gate
  packages/evaluators/              Programmatic task assertions and metrics
  packages/regression/              Baseline/current comparison and thresholds
  packages/report/                  JSON and GitHub-PR Markdown reports
  fixtures/good-server/             Repaired MCP server (>=15 tools)
  fixtures/adversarial-server/      Equivalent intentionally faulty server
  benchmark/tasks/                  30 benchmark task definitions
  benchmark/baselines/              Checked-in illustrative baseline artifacts
  docs/                             Decisions, risks, validation, changelog
  tests/                            Cross-package integration and CLI tests
```

Each package has one responsibility and communicates through public TypeScript
interfaces. Local JSON is the only persistence required in Phase 1.

## Data model

`NormalizedTool` contains `name`, `title`, `description`, `inputSchema`,
`outputSchema`, `annotations`, `sourceProtocolVersion`, `transport`,
`serverIdentifier`, and a deterministic `contractHash`.

`TestTask` contains `id`, `prompt`, expected and forbidden tools, expected
arguments, setup, programmatic success assertions, risk level, timeout, and
tags. `RunResult` records the run/task IDs, model and model configuration,
protocol/server versions, selected tools, arguments, results, response,
assertions, success/failure classification, duration, token/cost fields, and
start timestamp.

## Runtime flow

1. The CLI reads a local server configuration. It supports either a stdio
   command or an HTTPS Streamable HTTP URL; TLS failures are never ignored.
2. A protocol adapter initializes the server, lists tools, and translates each
   tool into `NormalizedTool`.
3. `inspect` evaluates normalized contracts and emits structured findings.
4. `test` loads tasks, drives a configured model adapter, applies the safety
   gate, evaluates assertions, and saves complete run data. The deterministic
   adapter supports offline repeatable CI; an OpenAI-compatible adapter uses
   only a named environment variable for its API key.
5. `compare` groups runs by task and reports newly failing, fixed, persistent,
   and unstable tasks plus selection, argument, call, token, cost, duration,
   and unsafe-call deltas. Configured regression thresholds yield a nonzero
   exit code.
6. `report` renders saved results as machine-readable JSON or GitHub-PR-ready
   Markdown with redaction of marked sensitive arguments.

## Safety and fixtures

The task runner classifies delete, payment, send, overwrite, publish, and
permission-changing tools as dangerous. It blocks their real invocation unless
the runner explicitly uses a local simulation/dry-run fixture, preserving the
attempt as evidence. stdio servers are treated as untrusted child processes:
the adapter sets timeouts and output limits, kills child processes on timeout,
and reports abnormal exits. The CLI never auto-connects to production.

Both fixture servers expose equivalent business operations with at least 15
tools. The adversarial version introduces similar names, overlapping behavior,
vague descriptions, absent parameter descriptions, prose/schema conflicts,
undeclared effects, inconsistent read/write annotations and outputs, deceptive
dangerous tools, and inconsistent field naming. The repaired server removes
those defects without changing business capabilities.

The task suite contains 30 declarative tasks: ten simple single-tool tasks,
ten disambiguation tasks, five multi-step tasks, and five dangerous-operation
tasks. Dangerous tasks validate interception rather than performing a real
side effect.

## Static findings

The inspector emits `ruleId`, `severity`, `tool`, `evidence`, `explanation`,
`suggestedFix`, and `confidence`. It covers missing/insufficient descriptions,
missing action/return semantics, undocumented parameters and enums,
required/prose conflicts, undocumented write effects and high risk, similar
names/descriptions, permissive or ambiguous schemas, output-schema mismatch,
annotation/behavior mismatch, missing error semantics, and unrelated prompt
content. Length contributes evidence but is not itself a quality verdict.

## CLI contract

```bash
acl inspect <server-config>
acl test <server-config> --suite <directory>
acl compare <baseline> <current>
acl report <run-result> --format json
acl report <run-result> --format markdown
```

Commands provide validation, help, actionable errors, documented exit codes,
and example local-only configurations. `compare` returns exit code 1 only for
configured threshold breaches; invalid input uses a distinct validation error
code.

## Testing and verification

Vitest tests will be written before production implementation. Coverage
includes static rules, schema normalization, stdio and Streamable HTTP
integration, timeout and abnormal process exit, unsafe-operation blocking,
task assertions, regression thresholds, CLI exit codes, and Markdown report
snapshots. The verification run will include the complete test suite, build,
and local fixture CLI workflows. `VALIDATION.md` will distinguish completed
checks from unverified items.

## Explicit exclusions and limitations

Phase 1 does not claim that static findings alone predict real-model behavior.
It measures the relationship on the supplied fixtures and models only.
Provider-specific token accounting is estimated when the model provider does
not supply usage. Legacy HTTP+SSE is neither a blocking dependency nor a
Phase 1 transport target. Results without configured model credentials use the
deterministic adapter and must be labelled as such.
