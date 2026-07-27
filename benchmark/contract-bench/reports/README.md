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
Every decision names a local evidence type, relative path, and SHA-256 digest.
The reporter binds that evidence to the target revision and contract hash.
True-positive and false-positive entries must reference an emitted finding;
the false-negative must reference a separately verifiable contract observation
and must be absent from the emitted-finding evidence.

The server section always separates verified public servers from declared
local mock/sandbox targets, excluded candidates, and unverified replacement
candidates. Model batches expected by `../budgets.json` remain `incomplete`
when an artifact is missing or stopped. Complete-batch cost remains `null` for
an incomplete benchmark, while `observedToDateUsd` retains every available
batch's actual spend; it is `null` only when no model artifact has observed
cost. A missing model artifact reports completed runs as unknown; stopped
artifacts retain their actual observed usage, spend, and accepted-run count.
Missing regression evidence follows the same incomplete-state convention.

Model artifacts are accepted only when their batch identity and effective
budget match the checked-in budget, all task IDs belong to the verified 300-task
catalogue, calibration selection and repeat indexes are coherent, and their
runs, variance, usage, cost, and completion state agree.

Input and output paths containing symbolic links are rejected. Reports select
and validate only the fields they disclose, redact sensitive field names, and
never reproduce model credentials or arbitrary input payloads.
