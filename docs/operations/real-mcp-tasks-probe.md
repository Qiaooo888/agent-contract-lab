# Operator-controlled MCP Tasks capability probe

## Purpose and authorization boundary

This optional procedure collects connection discovery and tool-capability
evidence from one MCP server chosen by the operator. It is not part of the
repository's checked-in acceptance evidence, and no real server was contacted
while preparing this procedure.

Do not run the probe until the operator has supplied and approved both:

- the exact server URL; and
- the path to a local ACL server configuration for that URL.

The current client is `@modelcontextprotocol/client` `2.0.0-beta.5`. It is a
beta dependency, not a stable MCP v2 release. A successful probe is evidence
about only the supplied endpoint at the recorded time.

## Allowed and prohibited operations

The allowed command is `acl probe`. It connects, performs protocol discovery,
lists tool capabilities, and emits the negotiated connection and Tasks
advertisement evidence. It does not invoke a listed tool.

For this procedure, do not run `acl test` or any `acl task` command. In
particular, do not run `acl task start`, `acl task input`, or `acl task cancel`:
those operations can invoke a remote tool, send `tasks/update`, or send
`tasks/cancel`. Do not substitute a custom client that sends those requests.
An advertised `io.modelcontextprotocol/tasks` extension is capability evidence,
not authorization to use Tasks.

## Local configuration

The operator supplies the real local configuration. This non-routable example
shows only its shape and must not be run as written:

```json
{
  "transport": "streamable-http",
  "url": "https://mcp.example.invalid/operator-approved-endpoint",
  "headers": {}
}
```

ACL requires HTTPS for Streamable HTTP. Keep the real configuration outside
version control. If authentication is required, inject it through the
operator's approved local secret workflow; never paste a credential into this
document, a shell history example, or a checked-in artifact. Review produced
output before sharing because redaction can cover only secrets known from the
configuration.

## Probe command

Replace the placeholder with the operator-supplied local path:

```bash
acl probe <operator-supplied-server-config.json>
```

Stop if the URL or configuration has not been supplied, the endpoint is not
approved, TLS validation fails, discovery is malformed, or the server asks for
broader authorization. Do not weaken TLS validation or fall back manually.

## Evidence record

Record the following without secrets:

- UTC timestamp and operator approval reference;
- configuration path or a non-secret identifier, not its credential values;
- endpoint origin, with sensitive query data removed;
- ACL version and exact client version `2.0.0-beta.5`;
- negotiated protocol and connection mode from the connection evidence;
- whether modern discovery advertised `io.modelcontextprotocol/tasks`;
- `acl probe` exit code and its redacted JSON evidence; and
- an explicit statement that no tool call, task creation, `tasks/update`, or
  `tasks/cancel` request was made.

Interpret `2025-11-25` legacy fallback as Tasks unsupported. For `2026-07-28`,
Tasks remain unsupported unless modern discovery explicitly advertises
`io.modelcontextprotocol/tasks`. Even when advertised, this probe ends after
discovery and tool-capability inspection.
