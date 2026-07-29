# Post-PoC roadmap

This roadmap records work intentionally excluded from the frozen
`v0.1.0-poc` evidence. None of these items is validated or delivered by the
Phase 1 PoC tag.

## Delivered local benchmark foundation

Post-PoC work now provides a schema-validated 30-target catalogue, 300 tasks,
bounded dry-run and controlled-model backend contracts, explicit adjudication
metrics, and a redacted aggregate reporter. The 30 targets are exactly 11
verified public servers plus 19 declared local mock/sandbox targets. One
controlled remote calibration plus two 10-request evaluation batches are
complete under the configured caps: evaluation-a scored 9/10, evaluation-b
scored 10/10, and no scenario regressed. This is evidence only for the bounded
local mock/sandbox batch; see [BENCH_VALIDATION.md](BENCH_VALIDATION.md).

The next planned `heldout-a` and `heldout-b` batches each use exactly 30 local
mock/sandbox tasks selected by the required public manifest and require an
untracked private runner manifest at execution. They are decision-only, with no
MCP tool calls permitted, and need separate operator authorization before a
remote run.

## Deferred validation

1. Expand the approved 30-target catalogue from 11 verified public servers
   plus 19 explicitly local mock/sandbox profiles to 30 verified public
   servers. This requires 9 additional medium and 10 additional complex
   public servers that meet the existing provenance, licensing, maintenance,
   isolation, and reproducibility bar. Then run the real-server benchmark with
   300 tasks, documented server selection, repeat policy, and redacted
   reproducible evidence. Until those replacements exist, every aggregate
   report must disclose the 11-public/19-local composition.
2. Extend the initial bounded Qwen evaluation into blinded, repeated model
   evaluations that cover the full task catalogue, capture model version,
   usage, pricing, variance, timeouts, and cost caps, and use independently
   held-out scenarios. The deterministic 30-task result and local 300-task
   catalogue validation must not be used as a substitute for that broader model
   evidence.
3. Perform production safety validation, including security review and
   OS-level isolation or an equivalent control for untrusted stdio commands.

## Deferred release work

4. Complete registry publication readiness for `@acl/cli`: approve a license,
   remove the intentional private-package guard, verify the packed contents,
   select a registry/access policy, and publish only through an approved
   operator release. Phase 2 provides a source-installable emitted CLI but did
   not publish it.
5. Promote the current local MCP `2025-11-25`/`2026-07-28` compatibility PoC
   only after the v2 client package leaves beta, upstream protocol guidance is
   reviewed, and external-server plus production acceptance evidence is
   approved. Until then, retain the exact legacy SDK `1.29.0`, beta client
   `2.0.0-beta.5`, strict failure-closed negotiation, and fixture-only claim.
6. Publish the composite Action only after an approved immutable release tag
   is pushed and remote workflow validation succeeds. The checked-in Action
   and example workflow are local repository artifacts, not a hosted Action or
   Marketplace release.

The local annotated `v0.1.0-poc` tag is a historical evidence marker, not a
published package release or production readiness claim.
