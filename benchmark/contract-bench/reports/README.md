# MCP Contract Bench reports

Run the aggregate reporter from the repository root:

```powershell
pnpm.cmd exec acl bench report artifacts/contract-bench
```

The command writes `contract-bench-report.json` and
`contract-bench-report.md` into the supplied artifact directory. It performs
no model or network call and does not read the model credential environment
variable.

Rule precision and recall cover only the explicitly reviewed entries in
`../adjudications.json`. The report publishes the rubric version, adjudicated
subset size, precision denominator, and recall denominator beside the metric;
it must not be presented as coverage of every finding.
The checked-in decisions are reproducible against the good and adversarial
local fixture contracts with `acl inspect`; the false-negative entry records a
separate manual contract review rather than inventing a missing emitted
finding.

The server section always separates verified public servers from declared
local mock/sandbox targets, excluded candidates, and unverified replacement
candidates. Model batches expected by `../budgets.json` remain `incomplete`
when an artifact is missing, stopped, or empty. Their cost is `null`, not zero;
`observedToDateUsd` is retained separately so partial spend is visible without
being mistaken for a complete total; it is also `null` when no model batch has
observed cost. Missing regression evidence follows the same incomplete-state
convention.

Input and output paths containing symbolic links are rejected. Reports select
and validate only the fields they disclose, redact sensitive field names, and
never reproduce model credentials or arbitrary input payloads.
