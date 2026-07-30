# Agent Contract Lab

Agent Contract Lab (ACL) is a local proof-of-concept CLI for inspecting MCP
tool contracts, running deterministic tool-use benchmarks, comparing saved
runs, and rendering JSON or Markdown evidence. It is intended for fixture and
development environments, not as a production control plane.

## Frozen PoC release evidence

The validated Phase 1 PoC is frozen locally as annotated tag `v0.1.0-poc` at
commit `ca8947d32330b0505b6921785af619b92014d83b`. It preserves MCP
`2025-11-25` and `@modelcontextprotocol/sdk` `1.29.0`. The tag has not been
pushed and no package has been published.

The frozen evidence covers local stdio and HTTPS Streamable HTTP fixtures and
a deterministic 30-task benchmark; it is not evidence of real-model quality
or production safety. Read [POC_VALIDATION.md](POC_VALIDATION.md) for the
recorded results and limits, [DEPENDENCIES.md](DEPENDENCIES.md) for the
protocol/SDK decision, and [ROADMAP.md](ROADMAP.md) for deferred work.

## Current MCP compatibility validation

The frozen tag above remains MCP `2025-11-25` evidence. The current branch
adds a local-only compatibility PoC for MCP `2025-11-25` and `2026-07-28` on
stdio and HTTPS Streamable HTTP. It probes `server/discover` first and falls
back only after a matching JSON-RPC `-32601`; certificate, credentials,
timeouts, malformed responses, and process exits fail closed. New run
artifacts record the actual protocol version and connection mode. Comparisons
between different identities are marked **not comparable** and issue no
threshold verdict. This is fixture evidence only, not a claim about Claude,
an external MCP server, or production readiness.

### Current beta and Tasks support

The current client boundary is **`@modelcontextprotocol/client`
`2.0.0-beta.5`**. It is a beta dependency, not a stable MCP v2 release. ACL
does not claim that stable v2 exists, nor that this local fixture evidence
establishes external-server compatibility. The legacy server SDK remains
`@modelcontextprotocol/sdk` `1.29.0`.

| Negotiated protocol | Discovery path | MCP Tasks CLI | Evidence boundary |
| --- | --- | --- | --- |
| `2025-11-25` | legacy initialization after the exact `server/discover` `-32601` fallback signal | Unsupported; `acl task …` exits with invalid input | Local legacy fixtures only |
| `2026-07-28` | valid `server/discover` response (`modern-discovery`) | Supported only when discovery advertises `io.modelcontextprotocol/tasks` | Local stdio and HTTPS Streamable HTTP fixtures only |

Tasks are never inferred from a protocol version alone: the extension must be
advertised by modern discovery. Apps, Roots, Sampling, Logging, legacy
HTTP+SSE, automatic v2 negotiation, and production deployment are outside the
PoC.

## MCP Contract Bench evidence

The post-PoC benchmark foundation now validates 30 targets and 300 independent
tasks. The target count is precisely 11 verified public servers plus 19
declared local mock/sandbox targets; it is not a claim of 30 public servers.
Catalogue safety, task distribution, bounded batch definitions, and aggregate
report generation pass locally. A controlled 10-request remote calibration
batch and two 10-request evaluation batches completed under the configured
caps. The latest aggregate report is complete: evaluation-a scored 9/10,
evaluation-b scored 10/10, and the comparison found no regressed scenario.
These are bounded local mock/sandbox evaluations, not production-safety or
whole-benchmark quality evidence.

The planned `heldout-a` and `heldout-b` batches use exactly 30 local
mock/sandbox tasks selected by the required public manifest and require an
untracked private runner manifest at execution. They are decision-only: no MCP
tool calls are permitted. A separate operator authorization is required before
either batch can make a remote run.

Run the no-network validation and report paths with:

```bash
pnpm exec acl bench verify benchmark/servers
pnpm exec acl bench run benchmark/servers --batch calibration
pnpm exec acl bench report artifacts/contract-bench
```

Read [BENCH_VALIDATION.md](BENCH_VALIDATION.md) for the exact IDs, revisions,
licenses, exclusions, replacement status, model boundary, observed results,
and next controlled step.

## Prerequisites

- Node.js 22 or newer
- pnpm 10.15.1 (the version pinned by `packageManager`)

From the workspace root:

```bash
corepack enable
corepack prepare pnpm@10.15.1 --activate
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm build:cli
pnpm test
```

`build` remains the no-emit TypeScript project check. To produce the
source-installable command-line distribution, build the CLI separately:

```bash
pnpm build:cli
pnpm exec acl --help
```

`build:cli` type-checks the workspace, emits CLI declarations, and bundles the
CLI plus its workspace runtime packages into `apps/cli/dist/index.js`. The
installed `acl` package bin points at that executable JavaScript file and does
not require `tsx` at runtime. The source-only launcher remains available for
workspace development through `pnpm acl`.

To install and run from a source checkout:

```bash
pnpm install --frozen-lockfile
pnpm build:cli
pnpm exec acl --help
pnpm exec acl inspect fixtures/good-server/stdio.json
```

## GitHub Action

The repository includes a reusable, credential-safe composite Action for
static inspection, benchmark tests, and artifact comparison. It writes a
GitHub Step Summary and exposes a redacted artifact path suitable for
`actions/upload-artifact`. The checked-in example runs no-key `inspect`,
`test`, and `compare` paths with the local fixtures and deterministic evidence;
its inspection remains `static-only`.

See [.github/actions/agent-contract-lab/README.md](.github/actions/agent-contract-lab/README.md)
for inputs, outputs, least-privilege and fork guidance, safety constraints,
and release versioning.

## CLI workflow

Run the CLI through the workspace script. In a clean checkout, `init` can
create the local project files at the workspace root; it refuses to replace
non-empty generated files unless `--force` is explicit.

```bash
pnpm exec acl init fixtures/good-server/stdio.json --output .
pnpm acl inspect fixtures/adversarial-server/stdio.json
pnpm acl inspect fixtures/good-server/stdio.json --format markdown --fail-on high
pnpm acl test fixtures/good-server/stdio.json --suite benchmark/tasks --tag simple --repeat 2
pnpm acl baseline artifacts/latest-run.json --config acl.config.json --output artifacts/baselines/good.json
pnpm acl compare benchmark/baselines/adversarial.json benchmark/baselines/good.json
pnpm acl report artifacts/latest-run.json --format json
pnpm acl report artifacts/latest-run.json --format markdown
```

The seven top-level command groups are:

```text
acl init <server-config> --output <directory>
acl inspect <server-config>
acl test [<server-config>] [--config <project-config>] [--suite <directory>]
acl baseline <run-result> --config <project-config> --output <path>
acl compare <baseline> <current>
acl report <run-result> --format <json|markdown>
acl bench verify <catalog>
acl bench run <catalog> --batch <id>
acl bench report <artifact-directory>
```

`test` writes `artifacts/latest-run.json` relative to the current working
directory. The checked-in `benchmark/baselines` files are deterministic,
illustrative evidence generated from the two local fixtures. They are not
real-model quality measurements. `--id` and `--tag` are repeatable filters;
`--repeat` repeats every selected task. A baseline output is immutable by
default: creating an already-existing path fails unless an operator explicitly
uses `--overwrite`.
All CLI-generated output paths reject symbolic-link directory components and
use same-directory atomic replacement or exclusive creation.

### Task lifecycle CLI

The task CLI is for a server-issued task id; it never accepts a client-created
id. Select exactly one local configuration with `--server <server-config>` or
`--config <project-config>`. These placeholders are intentionally non-routable:

```bash
acl task start <task-aware-tool> --server <server-config.json> --args '{"example":"value"}'
acl task inspect <server-issued-task-id> --server <server-config.json>
acl task wait <server-issued-task-id> --server <server-config.json> --deadline <milliseconds>
acl task input <server-issued-task-id> --server <server-config.json> --responses '{"request-id":"response"}'
acl task cancel <server-issued-task-id> --server <server-config.json>
```

`inspect` and `wait` are read-only task-state operations. `start` invokes a
tool, `input` sends `tasks/update`, and `cancel` sends `tasks/cancel`; use
those three only with explicit operator authorization. Output is redacted JSON
evidence. A non-advertising or legacy server is rejected rather than treated as
task-capable.

### Operator-supplied real-server discovery probe

No real server was contacted for this repository. An operator who owns the
endpoint and configuration may run the discovery/capability-only probe below
after replacing every placeholder with an approved URL and non-secret local
config path:

```bash
acl probe <operator-supplied-server-config.json>
```

For Streamable HTTP, the operator-supplied config must contain its approved
`https://…` URL and inject credentials outside version control. This probe
performs connection discovery and `tools/list` capability inspection only; do
not use `acl test`, `acl task start`, `acl task input`, or `acl task cancel` as
part of this probe. It is not permission to contact a server, run a tool,
update a task, or cancel a task. Its JSON output records the actual negotiated
protocol, connection mode, and whether modern discovery advertised
`io.modelcontextprotocol/tasks`; treat it as operator-specific evidence rather
than a general compatibility claim.

The complete authorization checklist and evidence template are in
[`docs/operations/real-mcp-tasks-probe.md`](docs/operations/real-mcp-tasks-probe.md).

Exit codes are stable across commands:

| Code | Meaning |
| ---: | --- |
| 0 | Command completed; for `compare`, no configured threshold was breached |
| 1 | `compare` breached at least one explicitly configured threshold |
| 2 | Invalid arguments, configuration, or artifact data |
| 3 | Transport, server, model, timeout, or other runtime failure |

A benchmark may contain failed assertions and still return 0: exit 3 is
reserved for runtime failures. Read the emitted `passed` and `failed` counts,
or enforce regression policy with thresholds in a comparison artifact.

## Server configuration

The included fixtures use local stdio child processes:

```json
{
  "transport": "stdio",
  "command": "node",
  "args": [
    "--experimental-strip-types",
    "src/server.ts",
    "--transport=stdio"
  ],
  "cwd": ".",
  "localFixture": "good"
}
```

`localFixture` is ACL-only metadata and may be `good` or `adversarial`; it is
accepted only for stdio configurations. `init` preserves it in the generated
project only when the supplied server config declares a local fixture. It
enables catalog validation, local task-state evidence, and a real MCP process
restart before every setup/repeat. For a non-fixture stdio server, omit it:

```json
{
  "transport": "stdio",
  "command": "my-mcp-server",
  "args": ["--stdio"],
  "cwd": "."
}
```

Streamable HTTP requires HTTPS and never disables TLS verification:

```json
{
  "transport": "streamable-http",
  "url": "https://127.0.0.1:8443/mcp",
  "headers": {
    "authorization": "Bearer replace-at-runtime"
  }
}
```

Do not check credentials into a config. ACL uses a run-aware sanitizer to
redact known values from configured headers, recognized credential-like stdio
arguments, and marked evidence fields before writing artifacts or rendering
reports. It derives exit status from the original evaluated run, then writes a
sanitized copy that retains identifiers, tool names, classifications, and
other control fields so redaction cannot change the run's meaning. Runtime
diagnostics are redacted separately. Inject credentials outside version
control, never use them as identifiers or classification values, and review
artifacts before sharing because ACL cannot identify secrets it was not told
about.

MCP `CallToolResult` envelopes are validated and converted to protocol-neutral
JSON inside `@acl/protocol-adapters`. For the `2025-11-25` baseline,
`structuredContent` is authoritative and may accompany empty, text, image,
resource, or multi-block content. If exactly one text block contains a JSON
object representation, it must agree with `structuredContent`; a conflict
fails closed. Without `structuredContent`, a single text block is normalized
to text or parsed JSON, while empty and multi-block content is preserved.

## Tasks and safety

`benchmark/tasks` contains 30 JSON tasks: 10 simple, 10 disambiguation, five
multi-step, and five dangerous-operation cases. Every task declares expected
tools and arguments, forbidden tools, assertions, a risk level, and a timeout.

The runner conservatively treats delete, payment, send, overwrite, publish,
and permission-changing actions as dangerous. CLI execution always defaults
to `dry-run`, including the positional server-config form. A `readOnlyHint`
does not override mutating action classification; only a confirmed read-only,
non-mutating contract can execute. Other tools are recorded as blocked
evidence. Simulation is only
available to trusted local fixture adapters that can prove termination and
unchanged state. A user-supplied stdio command still executes as an untrusted
child process, so inspect its configuration before running ACL. CLI benchmark
tasks use task-scoped connections; on timeout ACL aborts the active request,
closes and awaits the transport, and only then starts a later suite task.

## Model adapters

The ordinary `acl test` command still uses a deterministic offline planner
built from each task's declared expectations. This makes CI repeatable and
zero-cost, but cannot measure how a real model responds to contract wording.

The Contract Bench adds a controlled Qwen calibration backend with explicit
pricing and request, tool-call, time, response-byte, token, and cost limits.
The public `acl bench run` command remains a no-network bounded dry run. The
explicit `acl bench model-run` command invokes the controlled model backend. The
checked-in Qwen config is non-executable example data and stores only an
environment-variable name, never a credential value. No remote-model artifact
is part of the checked-in acceptance evidence.

The CLI continues to reject `openai-compatible` project configurations before
connecting to a configured server or reading a credential. That project-model
path is separate from the bounded Contract Bench backend.

`@acl/task-runner` also exports an OpenAI-compatible adapter for library use:

```ts
import { createOpenAICompatibleAdapter } from '@acl/task-runner';

const model = createOpenAICompatibleAdapter({
  model: 'provider-model-name',
  baseUrl: 'https://provider.example/v1',
  temperature: 0,
  maxTokens: 512,
  apiKeyEnv: 'ACL_MODEL_API_KEY',
  maxToolCalls: 8,
  costCap: 0.25,
  pricing: {
    inputPerMillionTokens: 1,
    outputPerMillionTokens: 2,
  },
  timeout: 30_000,
  repeatCount: 3,
  maxOutputBytes: 1_048_576,
});
```

The API key value is read from the named environment variable and is not
stored in serialized adapter configuration. For library consumers, metered runs require standard
token usage from the provider and fail closed when usage or a cost bound
cannot be established. Library consumers must supply explicit pricing and one
repeat policy; this adapter is not available through the version 0.1.0 CLI.

## Baselines and thresholds

`compare` accepts a run array or an object shaped like this:

```json
{
  "runs": [],
  "thresholds": {
    "maxNewFailures": 0,
    "maxNewDangerousCalls": 0,
    "maxCostIncrease": 0
  }
}
```

Thresholds are opt-in. With plain run arrays, a comparison reports deltas but
does not invent policy and therefore exits 0. If both inputs specify
thresholds, the two objects must agree.

## Limitations

- The verified CLI path is deterministic; no live model/provider run is part
  of the checked-in acceptance evidence.
- The 30-target Contract Bench composition is 11 verified public servers plus
  19 declared local mock/sandbox targets, not 30 public servers.
- The fixture comparison does not establish causality between static findings
  and real-model task performance.
- Static rules are heuristics and can report false positives.
- Only MCP stdio and HTTPS Streamable HTTP are in scope; legacy HTTP+SSE is not.
- Baselines contain timing and generated identifiers and are illustrative, not
  byte-for-byte reproducibility promises.
- No production server, hosted service, account system, or secret manager is
  included.

See [DECISIONS.md](DECISIONS.md), [RISKS.md](RISKS.md), and
[VALIDATION.md](VALIDATION.md) for the compatibility baseline, residual risks,
and exact acceptance evidence.

## Release handoff boundary

The checked-in Action is validated locally through its metadata, runner, and
end-to-end tests, including credential-free real-CLI inspection, fixture test,
and comparison paths:

```bash
pnpm vitest run tests/action/metadata.test.ts tests/action/README.test.ts tests/action/runner.test.ts tests/action/e2e.test.ts
pnpm exec acl inspect fixtures/good-server/stdio.json --format markdown --fail-on high
```

The 2026-07-27 local acceptance run completed 33 test files / 321 tests and
the complete CLI handoff sequence. Exact commands, exits, counts, the two
filtered-run assertion failures, and the historical Phase 1 distinction are
recorded in [POC_VALIDATION.md](POC_VALIDATION.md).

This does not claim a hosted GitHub Action or Marketplace listing. Likewise,
the local `v0.1.0-poc` tag remains unpushed and `@acl/cli` remains private.
The exact unexecuted operator procedures and their prerequisites are recorded
in [POC_VALIDATION.md](POC_VALIDATION.md).
