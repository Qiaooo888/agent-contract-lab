# Qwen Tool Catalog Context Design

## Goal

Give the model the exact discovered tool names for each benchmark target so its
structured `tools` selection can be scored against task assertions fairly.

## Request contract

The fixed system message continues to require the compact JSON answer. A second
system message lists the target ID and sorted discovered tool names loaded from
the verified catalogue evidence. It states that every `tools` item must be
selected exactly from that list. The unchanged task prompt remains the user
message.

## Validation

Before a provider call, the adapter validates that the task target is verified
and that every expected assertion tool exists in the discovered list. The
response schema remains unchanged; selected names outside the list are a
deterministic `unknown-selected-tool` score failure, not a transport error.

## Privacy and safety

Only target ID and public/mock/sandbox discovered tool names are sent. No
credentials, raw replies, or tool outputs are included. Existing controlled
resource caps and no-tool-execution rule remain unchanged.

## Tests

Local provider tests assert the exact sorted tool context, unchanged user
prompt, missing-target rejection before fetch, and out-of-catalog selected-tool
failure scoring without raw response retention.
