# Changelog

All notable changes to this proof of concept are documented here.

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

### Known limitations

- CLI acceptance is deterministic and does not include a live model/provider.
- Static findings are heuristic; the repaired fixture retains one medium
  action-semantics finding.
- No publishable bundle, SaaS control plane, production defaults, legacy SSE
  transport, or protocol compatibility beyond `2025-11-25` is claimed.
