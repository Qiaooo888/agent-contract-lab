# Changelog

All notable changes to this proof of concept are documented here.

## Unreleased - Phase 2 release foundation

### Added

- Six-command CLI contract: `init`, `inspect`, `test`, `baseline`, `compare`,
  and `report`, including JSON/Markdown inspection and reporting, repeatable
  task filters, repeated runs, and immutable baseline creation.
- Emitted, source-installable CLI build and a reusable composite Action with
  redacted artifacts, step summaries, threshold propagation, least-privilege
  guidance, and credential-free `static-only` inspection.
- Local release-foundation acceptance and operator handoff documentation.

### Fixed

- Gave the real CLI build/pack/offline-install/bin integration smoke a scoped
  30-second test budget after full-suite process contention reproducibly
  exceeded Vitest's 5-second unit-test default; no global timeout changed.

### Release boundary

- No tag was pushed, no package was published, and no Action was published or
  exercised on a hosted GitHub runner.
- No real server or real model/provider quality validation is represented;
  those benchmarks remain deferred.

## 0.1.0 - 2026-07-26

### Added

- Local `acl` CLI with `inspect`, `test`, `compare`, and `report` commands and
  distinct success, threshold, validation, and runtime exit codes.
- MCP stdio and HTTPS Streamable HTTP adapters on the `2025-11-25` protocol
  baseline using the v1 TypeScript SDK.
- Normalized contract models, deterministic hashing, and 17 static inspector
  rules with structured evidence and suggested fixes.
- Provider-neutral task runner, deterministic and OpenAI-compatible model
  adapters, conservative dangerous-call blocking, cost/timeout limits, and
  local simulation integrity checks.
- Programmatic evaluators, regression thresholds, and redacting JSON/Markdown
  report renderers.
- Equivalent adversarial and repaired local servers, 30 benchmark tasks, and
  checked-in deterministic baseline/comparison artifacts.
- Frozen-install, typecheck, ESLint, build/check, full-test, CLI example, and
  formal validation documentation.

### Fixed

- Centralized recursive redaction of known configured and marked sensitive
  evidence before artifact persistence and report rendering while preserving
  run identifiers, classifications, and other control semantics.
- Classified runtime failures from the original evaluated run so a configured
  secret matching `tool-error` or part of `timeout` cannot change exit 3.
- Propagated task cancellation into MCP calls and made CLI task connections
  close and terminate before a timed-out suite advances.
- Centralized MCP tool-result normalization in the protocol adapter so runner
  references and evaluator assertions consume the same JSON shape, including
  valid empty and multimodal `2025-11-25` results; a single conflicting JSON
  text representation still fails closed.

### Known limitations

- CLI acceptance is deterministic and does not include a live model/provider.
- Static findings are heuristic; the repaired fixture retains one medium
  action-semantics finding.
- At the frozen Phase 1 commit there was no publishable bundle. Phase 2
  supersedes only that packaging limitation with a private source-installable
  CLI; no registry publication, SaaS control plane, production defaults,
  legacy SSE transport, or protocol compatibility beyond `2025-11-25` is
  claimed.
