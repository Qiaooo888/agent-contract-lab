# Held-out Qwen Evaluation Design

## Goal

Add a controlled, reproducible second-phase evaluation that measures the
configured Qwen model on 30 held-out Contract Bench tasks. It extends, but does
not replace, the completed 10-scenario A/B observation. It does not execute MCP
tools, store credentials or raw model text, claim full-catalogue quality, or
claim production safety.

## Scope and split

The runner will select exactly 30 existing task IDs from the 300-task
catalogue. Selection is deterministic and recorded in a checked-in public
manifest. It must contain 10 simple, 10 disambiguation, 5 multistep, and 5
risk/error tasks, with 15 mock and 15 sandbox tasks. The manifest must exclude
the ten task IDs used by the current `evaluation-a` and `evaluation-b` runs.

The target, category, safety mode, task ID, and a SHA-256 commitment are public
metadata. The scorer's expected decision and tool set are copied into a
separate, operator-controlled private runner manifest. A canonical digest of
that manifest is recorded in the public manifest. The runner refuses to score
when the private manifest is absent, malformed, does not match the public
digest, does not describe exactly the selected task IDs, or disagrees with the
selected source-task assertions.

Existing task prompts and assertions remain unchanged. The model receives the
task prompt exactly as it does today plus the existing verified per-target tool
catalogue context. Neither the source assertion nor the private runner manifest
is put into a model request, persisted in a public report, or logged. "Held
out" therefore means held out from the evaluated model and from the prior 10
scenario observation; it is not a secrecy claim against a repository reader.

## Batches and limits

Two new batches, `heldout-a` and `heldout-b`, run the same manifest once each.
They are independent remote requests, each capped separately. Their configured
limits must be positive and no less restrictive than the local model
configuration: request count, tool calls, wall clock, response bytes, token
metering, and attributed cost are all enforced before or during the run.

The model operation remains decision-only. It neither connects to nor invokes
an MCP tool. Missing credentials, missing usage, invalid structured answers,
unknown selected tools, malformed manifests, hash mismatch, and any cap breach
fail closed. A cap breach records a bounded incomplete artifact rather than
silently continuing.

## Scoring and reporting

Scoring reuses the existing structured-answer rules. A task passes only when
the selected decision and ordered-set-equivalent tool set match the private
expected answer exactly. Existing explicit failure codes are preserved,
including malformed answer, unknown selected tool, tool-set mismatch, and
decision mismatch.

The aggregate report adds a held-out section with both batch states, completed
run counts, score rates, failure-code totals, category score rates, mock versus
sandbox score rates, per-task two-run variance, and regression/improvement task
IDs. It records the public manifest digest and private-manifest commitment, not
the private expectations, raw text, prompts, API key, or request headers.

A complete comparison requires both held-out batches to cover the same 30 task
IDs and matching commitments. Otherwise report status is incomplete and no
regression conclusion is emitted.

## Verification

Automated tests must prove:

- deterministic 30-task stratification, 15/15 safety balance, and exclusion of
  the existing ten evaluation tasks;
- canonical commitment validation, rejection of a missing, mismatched, or
  source-inconsistent private manifest, and no expected answer leaking into a
  public artifact or model request;
- budget stops, structured-answer failure codes, and no-MCP-tool execution;
- correct category/safety aggregation, variance, and regression comparisons;
- CLI argument validation and no-network dry-run validation.

Before an operator authorizes either remote held-out batch, the offline suite,
lint, typecheck, build, catalogue verification, and report validation must pass.

## Acceptance boundary

The phase is accepted only when the implementation produces valid no-network
artifacts and the two independently authorized held-out batches complete within
their caps. Any resulting score describes these 30 local mock/sandbox tasks
only. It is not evidence for all 300 tasks, public-server quality, production
safety, or provider billing.
