# Post-PoC roadmap

This roadmap records work intentionally excluded from the frozen
`v0.1.0-poc` evidence. None of these items is validated or delivered by the
Phase 1 PoC tag.

## Delivered local benchmark foundation

Post-PoC work now provides a schema-validated 30-target catalogue, 300 tasks,
bounded dry-run and controlled-model backend contracts, explicit adjudication
metrics, and a redacted aggregate reporter. The 30 targets are exactly 11
verified public servers plus 19 declared local mock/sandbox targets. The local
acceptance report is intentionally incomplete: a 10-request bounded remote
calibration batch completed under the configured caps, while evaluation-a,
evaluation-b, and regression artifacts remain absent. See [BENCH_VALIDATION.md](BENCH_VALIDATION.md).

## Deferred validation

1. Expand the approved 30-target catalogue from 11 verified public servers
   plus 19 explicitly local mock/sandbox profiles to 30 verified public
   servers. This requires 9 additional medium and 10 additional complex
   public servers that meet the existing provenance, licensing, maintenance,
   isolation, and reproducibility bar. Then run the real-server benchmark with
   300 tasks, documented server selection, repeat policy, and redacted
   reproducible evidence. Until those replacements exist, every aggregate
   report must disclose the 11-public/19-local composition.
2. Run blinded, repeated evaluations against at least one explicitly selected
   real model/provider, capturing model version, usage, pricing, variance,
   timeouts, and cost caps. Begin with a non-secret local config containing
   current positive pricing and cost caps, then review the bounded calibration
   artifact before authorizing either evaluation batch. The deterministic
   30-task result and local 300-task catalogue validation must not be used as a
   substitute for a completed model run.
3. Perform production safety validation, including security review and
   OS-level isolation or an equivalent control for untrusted stdio commands.

## Deferred release work

4. Complete registry publication readiness for `@acl/cli`: approve a license,
   remove the intentional private-package guard, verify the packed contents,
   select a registry/access policy, and publish only through an approved
   operator release. Phase 2 provides a source-installable emitted CLI but did
   not publish it.
5. Review the MCP specification, registry guidance, and SDK release line
   before considering any protocol or SDK upgrade. Retain MCP `2025-11-25`
   and `@modelcontextprotocol/sdk` `1.29.0` until that review and its complete
   regression/acceptance validation are approved.
6. Publish the composite Action only after an approved immutable release tag
   is pushed and remote workflow validation succeeds. The checked-in Action
   and example workflow are local repository artifacts, not a hosted Action or
   Marketplace release.

The local annotated `v0.1.0-poc` tag is a historical evidence marker, not a
published package release or production readiness claim.
