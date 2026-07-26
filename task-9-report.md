# Task 9 report: CLI commands, validation, and exit codes

## Delivered

- Added the executable Commander-based `acl` CLI with `inspect`, `test`, `compare`, and `report` commands.
- Wired contract discovery/inspection, deterministic benchmark execution, persisted run artifacts, regression comparison, and JSON/Markdown rendering to the existing workspace packages.
- Added validated local stdio configurations for the adversarial and repaired fixture servers.
- Implemented the documented exit codes: 0 for successful command execution, 1 only for configured threshold breaches, 2 for invalid arguments/configuration/artifacts, and 3 for transport or runtime failures.
- Added actionable help and examples, including no-argument help, plus runtime error redaction for configured header and credential values.
- Added end-to-end red-green CLI coverage using real child processes and local MCP fixtures.
- Added a type-only readonly-array narrowing in the report renderer so the CLI project can include the existing report package in workspace typechecking.
- Review fix round 1: `acl test` now executes every safe call through the configured MCP adapter, while local fixture support supplies only reset/snapshot safety decoration and fresh per-task stdio isolation. MCP handler errors are persisted before exit 3; wrong-but-valid results remain benchmark assertion failures with exit 0.
- Review fix round 1: stdio credential flags are redacted in separated and `--flag=value` forms, server configuration rejects unknown keys, and threshold configuration equality is structural rather than insertion-order-sensitive.
- Final review: configured header and argv credential values are recursively redacted before persistence and rendering, including values echoed by a server into a tool error.
- Final review: CLI tasks use task-scoped MCP connections, forward `AbortSignal`, and expose adapter closure so a timeout awaits real child termination before a later task begins.
- Final review: `CallToolResult` normalization now lives only in `@acl/protocol-adapters`; malformed or conflicting envelopes fail closed, while runner references and evaluator assertions consume protocol-neutral JSON.

## Verification

- `pnpm.cmd vitest run tests/adapters tests/runner/result-references.test.ts tests/benchmark/tasks.test.ts tests/fixtures tests/evaluators/evaluate.test.ts tests/cli/commands.test.ts tests/report/render.test.ts` — 81 passed.
- `pnpm.cmd acl test fixtures/good-server/stdio.json --suite benchmark/tasks` — 30 runs, 30 passed, 0 failed.
- `pnpm.cmd test` — 238 passed across 23 files.
- `pnpm.cmd typecheck` — passed.
- `pnpm.cmd lint` — passed.
- `pnpm.cmd exec acl --help` — executable help returned exit code 0.
- `pnpm.cmd acl report artifacts/latest-run.json --format markdown` — rendered the persisted 30-run artifact successfully.

## Concerns

- Regression thresholds are intentionally opt-in through a persisted artifact shaped as `{ "runs": [...], "thresholds": {...} }`; plain run arrays compare without inventing a threshold.
- The deterministic CLI adapter derives calls from declarative benchmark expectations. Real-model provider configuration remains available in the task-runner package but is not exposed as an additional Task 9 CLI option.
- Live-model/provider validation remains outside this deterministic CLI task.

## Commit

`fix: harden CLI execution boundaries`
