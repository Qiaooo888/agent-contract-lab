# Post-PoC roadmap

This roadmap records work intentionally excluded from the frozen
`v0.1.0-poc` evidence. None of these items is validated or delivered by the
Phase 1 PoC tag.

## Deferred validation

1. Curate and run a real-server benchmark with 300 tasks, with documented
   server selection, repeat policy, and redacted reproducible evidence.
2. Run blinded, repeated evaluations against at least one explicitly selected
   real model/provider, capturing model version, usage, pricing, variance,
   timeouts, and cost caps. The deterministic 30-task result must not be used
   as a substitute.
3. Perform production safety validation, including security review and
   OS-level isolation or an equivalent control for untrusted stdio commands.

## Deferred release work

4. Define the package/binary distribution contract, package metadata, and
   publication process; the current `noEmit` PoC build is not a publishable
   package.
5. Review the MCP specification, registry guidance, and SDK release line
   before considering any protocol or SDK upgrade. Retain MCP `2025-11-25`
   and `@modelcontextprotocol/sdk` `1.29.0` until that review and its complete
   regression/acceptance validation are approved.

The local annotated `v0.1.0-poc` tag is a historical evidence marker, not a
published package release or production readiness claim.
