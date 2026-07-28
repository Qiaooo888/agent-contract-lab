# Qwen Calibration CLI Design

## Goal

Expose the existing controlled benchmark-model backend through one explicit CLI
command so an operator can run a bounded Qwen calibration without placing a
credential in a file.

## Scope

Add `acl bench model-run <catalog> --batch calibration --model <path>`. The
command loads a non-secret local model configuration, uses only the named
environment variable for the credential, sends OpenAI-compatible chat
completion requests to the configured HTTPS base URL, and writes the existing
redacted model-batch artifact through the symlink-safe artifact path.

The first operator run is limited by the existing calibration design: no more
than 10 requests, 30 seconds, 20 tool calls, 1 MiB responses, 1024 output
tokens per request, and USD 1 equivalent attributed cost. Coding Plan billing
is a subscription, so the cost field is explicitly an operator-approved
attribution rather than an invoice amount.

## Safety and failure behavior

- The key is read only inside the metered operation and is never persisted,
  rendered, or included in errors.
- Every request uses the runner-provided `AbortSignal`; connection, non-JSON,
  malformed-usage, or HTTP errors fail closed and create an incomplete batch.
- The request body asks for no external tools. Reported tool calls are zero.
- Provider response usage is required and validated before acceptance.
- The public `acl bench run` command remains offline dry-run; only the new,
  explicit `model-run` command can connect.

## Testing

Tests inject a local HTTP server and verify endpoint/path/body, bearer
credential non-leakage, response usage mapping, abort/error behavior, cap
stops, redacted artifact output, and that normal dry-run never connects.
