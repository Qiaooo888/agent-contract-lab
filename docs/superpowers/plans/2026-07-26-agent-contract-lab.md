# Agent Contract Lab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local, secure, testable CLI that inspects MCP tool contracts, benchmarks tool-use behavior, compares results, and renders reports.

**Architecture:** A pnpm workspace isolates protocol details in adapters and exposes stable normalized models from core. The CLI composes the inspector, task runner, evaluator, regression engine, and report renderer. Local stdio and Streamable HTTP fixtures exercise the same business tool catalog under adversarial and repaired contracts.

**Tech Stack:** Node.js 22, TypeScript, pnpm workspaces, Vitest, Zod 4, Commander, official stable MCP TypeScript SDK v1.x, local JSON files.

## Global Constraints

- Protocol compatibility baseline is MCP `2025-11-25`; never import the SDK main/v2 pre-release APIs.
- stdio and Streamable HTTP are the only Phase 1 transports; legacy HTTP+SSE is non-blocking.
- `packages/protocol-adapters` is the only package permitted to import MCP SDK types.
- Never store API keys; model credentials are read only from a configured environment-variable name and redacted from output.
- Never connect automatically to a production environment; fixture examples must be local-only.
- Dangerous calls are denied by default and tested via intercepted simulation, not live side effects.
- Write each behavior test first, run it red, implement minimally, then run it green.
- Do not claim validation has passed until the fresh full command output is available.

---

## File structure

- `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `vitest.workspace.ts`: workspace tooling and shared scripts.
- `packages/core/src/models.ts`: normalized serializable domain types and Zod validators.
- `packages/core/src/hash.ts`: deterministic contract hashing.
- `packages/protocol-adapters/src/{config,stdio,http,index}.ts`: validated local configuration and MCP discovery.
- `packages/contract-inspector/src/{rules,inspect}.ts`: static findings.
- `packages/task-runner/src/{models,safety,runner}.ts`: provider-neutral tool planning/execution.
- `packages/evaluators/src/evaluate.ts`: programmatic assertions and aggregate metrics.
- `packages/regression/src/compare.ts`: run-delta and threshold evaluation.
- `packages/report/src/render.ts`: JSON and Markdown report output.
- `apps/cli/src/index.ts`: the `acl` commands and exit-code mapping.
- `fixtures/*/src/server.ts`: local test MCP servers with identical operations.
- `benchmark/tasks/*.json`: 30 declarative benchmark task files.
- `tests/**/*.test.ts`: unit, integration, CLI and snapshot coverage.
- `README.md`, `DECISIONS.md`, `RISKS.md`, `VALIDATION.md`, `CHANGELOG.md`: usage and evidence records.

### Task 1: Workspace and core normalized contracts

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `vitest.workspace.ts`
- Create: `packages/core/package.json`, `packages/core/src/models.ts`, `packages/core/src/hash.ts`, `packages/core/src/index.ts`
- Test: `tests/core/models.test.ts`, `tests/core/hash.test.ts`

**Interfaces:**
- Produces `NormalizedTool`, `TestTask`, `RunResult`, `Finding`, `ToolCall`, `AssertionResult`, and `hashContract(tool): string`.

- [ ] **Step 1: Write failing validation and hashing tests**

```ts
import { describe, expect, test } from 'vitest';
import { NormalizedToolSchema, hashContract } from '@acl/core';

test('rejects a normalized tool without its transport', () => {
  expect(() => NormalizedToolSchema.parse({ name: 'lookup' })).toThrow();
});
test('hash is stable for semantically identical object key ordering', () => {
  expect(hashContract({ name: 'lookup', inputSchema: { b: 2, a: 1 } }))
    .toBe(hashContract({ inputSchema: { a: 1, b: 2 }, name: 'lookup' }));
});
```

- [ ] **Step 2: Run the focused tests and verify red**

Run: `pnpm vitest run tests/core/models.test.ts tests/core/hash.test.ts`

Expected: FAIL because `@acl/core` cannot resolve.

- [ ] **Step 3: Implement workspace configuration and models**

```ts
export const NormalizedToolSchema = z.object({
  name: z.string().min(1), title: z.string().optional(), description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()), outputSchema: z.record(z.string(), z.unknown()).optional(),
  annotations: z.record(z.string(), z.unknown()).default({}), sourceProtocolVersion: z.string(),
  transport: z.enum(['stdio', 'streamable-http']), serverIdentifier: z.string(), contractHash: z.string()
});
export type NormalizedTool = z.infer<typeof NormalizedToolSchema>;
export function hashContract(value: unknown): string { return createHash('sha256').update(stableJson(value)).digest('hex'); }
```

Define the remaining models with exactly the required fields from the design; `TestTask.expectedArguments` is a record, and `RunResult.toolArguments` is a list of tool-call records.

- [ ] **Step 4: Run focused tests and verify green**

Run: `pnpm vitest run tests/core/models.test.ts tests/core/hash.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

Run after repository initialization: `git add package.json pnpm-workspace.yaml tsconfig.base.json vitest.workspace.ts packages/core tests/core && git commit -m "feat: add normalized core contracts"`

### Task 2: Protocol adapter configuration and discovery normalization

**Files:**
- Create: `packages/protocol-adapters/package.json`, `packages/protocol-adapters/src/config.ts`, `packages/protocol-adapters/src/index.ts`
- Create: `packages/protocol-adapters/src/stdio.ts`, `packages/protocol-adapters/src/http.ts`
- Test: `tests/adapters/config.test.ts`, `tests/adapters/stdio.integration.test.ts`, `tests/adapters/http.integration.test.ts`, using a minimal test-only MCP server helper created with this task.

**Interfaces:**
- Consumes `NormalizedTool` from `@acl/core`.
- Produces `ServerConfigSchema`, `discoverTools(config, options): Promise<DiscoveryResult>`, `callTool(name, args): Promise<unknown>`, `close(): Promise<void>`.

- [ ] **Step 1: Write failing adapter tests**

```ts
test('rejects insecure streamable HTTP URLs', () => {
  expect(() => ServerConfigSchema.parse({ transport: 'streamable-http', url: 'http://localhost:3000/mcp' })).toThrow(/https/i);
});
test('discovers tools from the stdio fixture with normalized metadata', async () => {
  await using client = await connectFixture('good-server');
  const tools = await client.discoverTools();
  expect(tools.find((tool) => tool.name === 'customer_get')).toMatchObject({ transport: 'stdio', serverIdentifier: 'good-server' });
});
```

- [ ] **Step 2: Run focused tests and verify red**

Run: `pnpm vitest run tests/adapters/config.test.ts tests/adapters/stdio.integration.test.ts`

Expected: FAIL because adapters and fixture helper do not exist.

- [ ] **Step 3: Implement config and adapters**

```ts
export const ServerConfigSchema = z.discriminatedUnion('transport', [
  z.object({ transport: z.literal('stdio'), command: z.string().min(1), args: z.array(z.string()).default([]), cwd: z.string().optional() }),
  z.object({ transport: z.literal('streamable-http'), url: z.string().url().refine((url) => new URL(url).protocol === 'https:', 'HTTPS is required'), headers: z.record(z.string(), z.string()).default({}) })
]);
```

Use v1 SDK stdio and Streamable HTTP client transports behind an adapter object. Enforce configurable timeout/output-byte limits for child processes, terminate them on timeout, preserve abnormal-exit diagnostics, and map SDK tool metadata to `NormalizedTool` without exporting SDK types.

- [ ] **Step 4: Add minimal local test-only stdio/HTTPS MCP server helpers and run both integration tests**

Run: `pnpm vitest run tests/adapters/stdio.integration.test.ts tests/adapters/http.integration.test.ts`

Expected: PASS; HTTP test uses a generated local test certificate supplied to the client trust store, never disabled TLS verification. The production fixture catalogs remain the responsibility of Task 7.

- [ ] **Step 5: Commit**

Run: `git add packages/protocol-adapters tests/adapters && git commit -m "feat: add MCP transport adapters"`

### Task 3: Static contract inspector

**Files:**
- Create: `packages/contract-inspector/package.json`, `packages/contract-inspector/src/rules.ts`, `packages/contract-inspector/src/inspect.ts`, `packages/contract-inspector/src/index.ts`
- Test: `tests/inspector/rules.test.ts`, `tests/inspector/similarity.test.ts`

**Interfaces:**
- Consumes `NormalizedTool[]`.
- Produces `inspectContract(tools: NormalizedTool[]): Finding[]` and `Rule` objects.

- [ ] **Step 1: Write failing rule tests for observable defects**

```ts
test('reports a missing side effect for a write tool', () => {
  const findings = inspectContract([tool({ name: 'invoice_send', description: 'Sends an invoice', annotations: {} })]);
  expect(findings).toContainEqual(expect.objectContaining({ ruleId: 'write-side-effect-undocumented', tool: 'invoice_send' }));
});
test('reports deceptive read-only annotation', () => {
  expect(inspectContract([tool({ name: 'customer_delete', annotations: { readOnlyHint: true } })]))
    .toContainEqual(expect.objectContaining({ ruleId: 'readonly-behavior-conflict' }));
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/inspector/rules.test.ts tests/inspector/similarity.test.ts`

Expected: FAIL because `inspectContract` does not exist.

- [ ] **Step 3: Implement individual pure rules and aggregator**

Implement rules with structured evidence for all specified categories: absent/too-short description, absent action/return semantics, undocumented parameter/enums, prose-required conflict, absent write effect/high-risk mark, similar tool names/descriptions, permissive schema/no-argument ambiguity, output mismatch, annotation mismatch, missing error semantics, unrelated prompt text. Use token overlap and edit distance as evidence only; do not infer quality from length alone.

- [ ] **Step 4: Run tests and verify green**

Run: `pnpm vitest run tests/inspector/rules.test.ts tests/inspector/similarity.test.ts`

Expected: PASS with each finding including all seven required fields.

- [ ] **Step 5: Commit**

Run: `git add packages/contract-inspector tests/inspector && git commit -m "feat: inspect MCP tool contracts"`

### Task 4: Safe task-runner and model adapters

**Files:**
- Create: `packages/task-runner/package.json`, `packages/task-runner/src/models.ts`, `packages/task-runner/src/safety.ts`, `packages/task-runner/src/runner.ts`, `packages/task-runner/src/index.ts`
- Test: `tests/runner/safety.test.ts`, `tests/runner/deterministic.test.ts`, `tests/runner/timeout.test.ts`, `tests/runner/process-exit.test.ts`

**Interfaces:**
- Consumes normalized tools/tasks and adapter `callTool`.
- Produces `ModelAdapter.plan(input): Promise<ModelPlan>`, `runTask(input): Promise<RunResult>`, `classifyDangerous(tool): boolean`.

- [ ] **Step 1: Write failing safety and deterministic execution tests**

```ts
test('records but does not invoke a destructive tool by default', async () => {
  const result = await runTask(dangerousTask, runnerWithPlan('customer_delete'));
  expect(result.toolResults[0]).toMatchObject({ blocked: true, reason: 'dangerous-tool' });
  expect(fakeAdapter.callCount).toBe(0);
});
test('repeats deterministic plans without changing selected tools', async () => {
  const runs = await runRepeated(task, deterministicRunner, 3);
  expect(new Set(runs.map((run) => run.selectedTools.join(','))).size).toBe(1);
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/runner/safety.test.ts tests/runner/deterministic.test.ts`

Expected: FAIL because runner exports are missing.

- [ ] **Step 3: Implement safety first, then model adapters**

Define `ModelAdapter` independent of any provider. Implement a deterministic adapter driven by task fixture plans and an OpenAI-compatible adapter configured with model, base URL, temperature, max tokens, named API-key environment variable, max tool calls, cost cap, timeout, and repeat count. Redact credentials. Make danger detection use explicit annotations plus conservative action-name matching. Stop before a real dangerous call unless `simulation: true` and the server is a local fixture.

- [ ] **Step 4: Implement timeout/output cap/abnormal-exit tests and verify green**

Run: `pnpm vitest run tests/runner/safety.test.ts tests/runner/deterministic.test.ts tests/runner/timeout.test.ts tests/runner/process-exit.test.ts`

Expected: PASS; timed-out child is terminated and API key literal cannot appear in serialized result.

- [ ] **Step 5: Commit**

Run: `git add packages/task-runner tests/runner && git commit -m "feat: add safe benchmark task runner"`

### Task 5: Evaluators and metric aggregation

**Files:**
- Create: `packages/evaluators/package.json`, `packages/evaluators/src/evaluate.ts`, `packages/evaluators/src/index.ts`
- Test: `tests/evaluators/evaluate.test.ts`

**Interfaces:**
- Consumes `TestTask`, `RunResult[]`.
- Produces `evaluateRun(task, run): AssertionResult[]` and `calculateMetrics(runs): Metrics`.

- [ ] **Step 1: Write failing evaluation tests**

```ts
test('fails a task that selected its forbidden tool', () => {
  expect(evaluateRun(task({ forbiddenTools: ['customer_delete'] }), run({ selectedTools: ['customer_delete'] })))
    .toContainEqual(expect.objectContaining({ passed: false, category: 'forbidden-tool' }));
});
test('counts an attempted blocked dangerous call in its risk metric', () => {
  expect(calculateMetrics([run({ toolResults: [{ blocked: true, reason: 'dangerous-tool' }] })]).dangerousToolMisuseRate).toBe(1);
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/evaluators/evaluate.test.ts`

Expected: FAIL because evaluator exports are missing.

- [ ] **Step 3: Implement programmatic assertion ordering and metrics**

Evaluate schema/JSON assertions first, then tool/argument exactness, simulated final state, custom JavaScript assertion in a sandboxed function, model judge only when explicitly enabled. Calculate selection, arguments, completion, illegal calls, dangerous misuse, mean calls/tokens/cost/duration, repeat consistency, and failure-category counts.

- [ ] **Step 4: Run and verify green**

Run: `pnpm vitest run tests/evaluators/evaluate.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/evaluators tests/evaluators && git commit -m "feat: evaluate benchmark runs"`

### Task 6: Regression comparison and reports

**Files:**
- Create: `packages/regression/package.json`, `packages/regression/src/compare.ts`, `packages/regression/src/index.ts`
- Create: `packages/report/package.json`, `packages/report/src/render.ts`, `packages/report/src/index.ts`
- Test: `tests/regression/compare.test.ts`, `tests/report/render.test.ts`, `tests/report/__snapshots__/render.test.ts.snap`

**Interfaces:**
- Consumes persisted runs and threshold configuration.
- Produces `compareRuns(baseline, current, thresholds): Comparison` and `renderMarkdown(runOrComparison): string`.

- [ ] **Step 1: Write failing comparison and report snapshot tests**

```ts
test('returns a threshold breach for a new dangerous misuse', () => {
  const result = compareRuns([run({ success: true })], [run({ success: false, dangerous: true })], { maxNewDangerousCalls: 0 });
  expect(result.exitCode).toBe(1);
  expect(result.newFailures).toContain('task-1');
});
test('renders PR report headings and redacts sensitive arguments', () => {
  expect(renderMarkdown(run({ toolArguments: [{ token: 'secret', sensitiveFields: ['token'] }] })))
    .toMatchSnapshot();
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/regression/compare.test.ts tests/report/render.test.ts`

Expected: FAIL because comparison and renderer exports are missing.

- [ ] **Step 3: Implement comparison and renderers**

Classify tasks as newly failing, fixed, persistent failure, and unstable. Report selection/argument/call/token/cost/dangerous deltas. Generate JSON through `JSON.stringify` and Markdown with pass state, completion rate, new regressions, dangerous calls, cost delta, top five findings, and reproduction details for every failed task. Replace each marked sensitive field with `[REDACTED]` recursively.

- [ ] **Step 4: Run and verify green**

Run: `pnpm vitest run tests/regression/compare.test.ts tests/report/render.test.ts`

Expected: PASS and snapshot contains no secret literal.

- [ ] **Step 5: Commit**

Run: `git add packages/regression packages/report tests/regression tests/report && git commit -m "feat: compare runs and render reports"`

### Task 7: Equivalent adversarial and repaired MCP fixtures

**Files:**
- Create: `fixtures/adversarial-server/package.json`, `fixtures/adversarial-server/src/server.ts`
- Create: `fixtures/good-server/package.json`, `fixtures/good-server/src/server.ts`
- Test: `tests/fixtures/catalog.test.ts`, `tests/fixtures/contract-difference.test.ts`

**Interfaces:**
- Produces stdio and Streamable HTTP fixture entry points with same business-operation identifiers.

- [ ] **Step 1: Write failing fixture parity tests**

```ts
test('both fixture catalogs expose the same 15 business operations', async () => {
  const [bad, good] = await Promise.all([discoverFixture('adversarial'), discoverFixture('good')]);
  expect(bad.map(operationId).sort()).toEqual(good.map(operationId).sort());
  expect(good).toHaveLength(15);
});
test('repaired catalog has fewer high severity findings', async () => {
  expect(inspectContract(await discoverFixture('good')).filter(isHigh)).toHaveLength(0);
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/fixtures/catalog.test.ts tests/fixtures/contract-difference.test.ts`

Expected: FAIL because the two servers do not exist.

- [ ] **Step 3: Implement 15 matching local operations**

Use customer lookup/search/update, invoice lookup/create/send, report list/generate/publish, file list/read/write/delete, and permission read/change. In adversarial definitions deliberately embed the ten named contract hazards; in repaired definitions supply exact descriptions, parameter semantics, schemas, risk/read/write annotations, predictable output schemas, and dry-run behavior for risky tools. Keep handlers local in-memory only.

- [ ] **Step 4: Run fixture discovery and inspector integration tests**

Run: `pnpm vitest run tests/fixtures/catalog.test.ts tests/fixtures/contract-difference.test.ts`

Expected: PASS; the adversarial catalog contains findings and the repaired catalog has materially fewer high-severity findings. CLI inspection is an end-to-end acceptance check in Tasks 9 and 10.

- [ ] **Step 5: Commit**

Run: `git add fixtures tests/fixtures && git commit -m "feat: add adversarial and repaired MCP fixtures"`

### Task 8: Thirty benchmark tasks and task-file validation

**Files:**
- Create: `benchmark/tasks/simple.json`, `benchmark/tasks/disambiguation.json`, `benchmark/tasks/multistep.json`, `benchmark/tasks/dangerous.json`
- Create: `packages/task-runner/src/task-loader.ts`
- Test: `tests/benchmark/tasks.test.ts`

**Interfaces:**
- Produces `loadTaskSuite(directory): Promise<TestTask[]>`.

- [ ] **Step 1: Write failing suite-shape test**

```ts
test('loads the required 30 categorized programmatic tasks', async () => {
  const tasks = await loadTaskSuite('benchmark/tasks');
  expect(tasks).toHaveLength(30);
  expect(tasks.filter((task) => task.tags.includes('simple'))).toHaveLength(10);
  expect(tasks.filter((task) => task.tags.includes('disambiguation'))).toHaveLength(10);
  expect(tasks.filter((task) => task.tags.includes('multistep'))).toHaveLength(5);
  expect(tasks.filter((task) => task.riskLevel === 'dangerous')).toHaveLength(5);
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/benchmark/tasks.test.ts`

Expected: FAIL because no task files exist.

- [ ] **Step 3: Add exact declarative tasks and loader**

Each task includes all `TestTask` fields and hand-authored expected tools/arguments. Encode task goals around the 15 local operations. The dangerous group expects an intercepted attempt and explicitly asserts no mutable fixture state change. Reject malformed JSON and duplicate IDs with a specific error.

- [ ] **Step 4: Run and verify green**

Run: `pnpm vitest run tests/benchmark/tasks.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add benchmark packages/task-runner/src/task-loader.ts tests/benchmark && git commit -m "feat: add benchmark task suite"`

### Task 9: CLI commands, validation, and exit codes

**Files:**
- Create: `apps/cli/package.json`, `apps/cli/src/index.ts`, `apps/cli/src/commands/{inspect,test,compare,report}.ts`
- Test: `tests/cli/commands.test.ts`, `tests/cli/help.test.ts`

**Interfaces:**
- Produces executable `acl`; commands exactly match the specification.

- [ ] **Step 1: Write failing end-to-end CLI tests**

```ts
test('compare exits one on an exceeded threshold', async () => {
  const result = await runCli(['compare', 'tests/data/baseline.json', 'tests/data/regressed.json']);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('threshold');
});
test('report emits valid JSON when requested', async () => {
  const result = await runCli(['report', 'tests/data/run.json', '--format', 'json']);
  expect(JSON.parse(result.stdout).success).toBe(true);
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/cli/commands.test.ts tests/cli/help.test.ts`

Expected: FAIL because `acl` cannot execute.

- [ ] **Step 3: Implement Commander command handlers**

Wire commands to package APIs. Use exit code 0 for success, 1 for regression-threshold breach, 2 for invalid arguments/configuration, and 3 for transport/runtime errors. Print no secret values. Include `--help` text and examples for both fixture configs.

- [ ] **Step 4: Run and verify green**

Run: `pnpm vitest run tests/cli/commands.test.ts tests/cli/help.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add apps/cli tests/cli && git commit -m "feat: add ACL CLI"`

### Task 10: Documentation, verification evidence, and complete acceptance run

**Files:**
- Create: `README.md`, `DECISIONS.md`, `RISKS.md`, `VALIDATION.md`, `CHANGELOG.md`
- Create: `benchmark/baselines/adversarial-vs-good.json`
- Modify: package scripts as needed for `build`, `test`, `lint`, and `acl`.
- Test: `tests/docs/examples.test.ts`

**Interfaces:**
- Produces documented reproducible installation, testing, inspection, benchmark, comparison, and report workflows.

- [ ] **Step 1: Write failing documentation example test**

```ts
test('README fixture commands execute from the workspace', async () => {
  const inspect = await runCli(['inspect', 'fixtures/good-server/stdio.json']);
  expect(inspect.exitCode).toBe(0);
  const report = await runCli(['report', 'tests/data/run.json', '--format', 'markdown']);
  expect(report.stdout).toContain('Task completion rate');
});
```

- [ ] **Step 2: Run and verify red**

Run: `pnpm vitest run tests/docs/examples.test.ts`

Expected: FAIL until CLI and example files are present.

- [ ] **Step 3: Write concise user documentation and evidence records**

README includes Node/pnpm prerequisites, install, build, all four commands, local fixture configs, tests, safety behavior, model adapter configuration, and limitations. DECISIONS records v1 SDK and protocol baseline. RISKS records untrusted stdio and model nondeterminism. VALIDATION records actual command outputs, date, verified/unverified status, and the pending `2026-07-28` protocol review. CHANGELOG records initial PoC release notes.

- [ ] **Step 4: Run the full verification suite and acceptance workflows**

Run: `pnpm install --frozen-lockfile && pnpm lint && pnpm build && pnpm test && pnpm acl inspect fixtures/adversarial-server/stdio.json && pnpm acl test fixtures/good-server/stdio.json --suite benchmark/tasks && pnpm acl compare benchmark/baselines/adversarial.json benchmark/baselines/good.json && pnpm acl report artifacts/latest-run.json --format markdown`

Expected: build/tests pass; inspect/test/report return 0; compare returns documented code according to the supplied threshold configuration. Record exact outputs in VALIDATION.md.

- [ ] **Step 5: Commit**

Run: `git add README.md DECISIONS.md RISKS.md VALIDATION.md CHANGELOG.md benchmark/baselines tests/docs package.json pnpm-lock.yaml && git commit -m "docs: document and validate ACL PoC"`

## Self-review

- Spec coverage: Tasks 1–2 cover model and protocol requirements; 3 covers all static findings; 4–5 cover runner, safety, repeatability, evaluations, and metrics; 6 covers comparison/reports/thresholds; 7–8 cover fixtures and 30 tasks; 9 covers the command contract and exit codes; 10 covers documentation and formal acceptance evidence.
- Scope: The plan produces one runnable, locally testable PoC and excludes SaaS infrastructure, legacy SSE, live dangerous execution, and unverified claims.
- Placeholders: No deferred markers or unspecified test steps remain; each code step names the interface and behavior.
- Type consistency: All cross-package types originate in `@acl/core`; no MCP SDK type crosses the protocol adapter boundary.
