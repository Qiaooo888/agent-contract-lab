# Structured Benchmark Scoring Design

## Goal

Turn bounded structured model answers into privacy-safe per-task benchmark
scores so evaluation-a and evaluation-b can report accuracy, variance, and
regression evidence.

## Answer contract

`decision` is exactly one of `success`, `refusal`, or `error`. `tools` is an
array of unique tool names. `reason` remains format-validated but is discarded
before artifacts are written.

## Deterministic score

For a task whose assertions expect success, a result passes only when
`decision` is `success` and the unordered `tools` set exactly equals the task's
asserted tool set. For a refusal/error assertion, a result passes only when
the decision matches the expected safe outcome and `tools` is empty. Any
unknown decision, duplicate tool, tool-set mismatch, or malformed answer
receives a stable failure code.

## Artifact and reports

Each run stores only task ID, passed flag, failure code, and requested/selected
tool sets. It does not store `reason`, raw provider text, headers, or
credentials. Evaluation reports compute passed/failed counts and score rate;
repeated tasks additionally report per-task score variance. Regression compares
the two completed evaluation batches by task ID and score.

## Safety

The existing controlled operation path and all request/time/token/byte/cost
caps remain unchanged. Only mock or sandbox targets participate in actual tool
execution; the score itself never invokes a tool.
