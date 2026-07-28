# Qwen Structured Calibration Design

## Goal

Keep calibration responses within the existing 2,048-token hard cap without
changing benchmark task meaning or weakening response-size enforcement.

## Request contract

The OpenAI-compatible operation sends two messages. A system message requires
one JSON object with exactly `decision`, `tools`, and `reason` fields; `reason`
is limited to 200 Chinese characters and no prose may appear outside JSON. The
user message remains the original benchmark task prompt unchanged.

## Acceptance and failure

The adapter parses the bounded response text as JSON. It accepts only a strict
object with a nonempty string `decision`, an array of string `tools`, and a
`reason` string of no more than 200 Unicode code points. Invalid JSON, unknown
fields, missing fields, or an oversized reason cause an explicit validation
failure. The metered runner records that response as stopped/incomplete; it
does not raise the token or byte cap.

## Safety

The existing 2,048 output-token, 64 KiB response, 4-minute wall-clock, ten
request, and USD 1 attributed-cost caps remain unchanged. Raw provider response
content and credentials remain absent from artifacts and errors.

## Tests

Local provider tests assert the two-message request shape, unchanged task
prompt, valid compact JSON acceptance, invalid/unknown/oversized JSON
rejection without content leakage, and unchanged normal dry-run isolation.
