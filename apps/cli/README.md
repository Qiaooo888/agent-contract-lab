# Agent Contract Lab CLI

`acl` inspects MCP tool contracts, runs deterministic local benchmarks, and
compares or renders saved run evidence. It is intended for local fixture and
development environments, not as a production control plane.

## Install from source

From the Agent Contract Lab workspace root, using Node.js 22 or newer and the
pnpm version pinned by the repository:

```bash
pnpm install --frozen-lockfile
pnpm build:cli
pnpm exec acl --help
```

The build emits a self-contained JavaScript command at `dist/index.js`. The
installed package exposes it as `acl` and does not require `tsx` at runtime.

## Commands

```text
acl init <server-config> --output <directory>
acl inspect <server-config>
acl test [<server-config>] [--config <project-config>] [--suite <directory>]
acl baseline <run-result> --config <project-config> --output <path>
acl compare <baseline> <current>
acl report <run-result> --format <json|markdown>
```

See the repository root README for configuration, safety, exit-code, and
compatibility details.

The release-foundation CLI is deterministic-only and rejects
`openai-compatible` project configurations until provider pricing and repeat
policy have an audited CLI contract. The task-runner library adapter remains
available to callers that supply those policies explicitly.

## License

This package is UNLICENSED. See `LICENSE` in this package for the applicable
notice.
