# Agent Contract Lab Action

This composite Action builds the checked-out Agent Contract Lab source and
runs the compiled `acl` command in `inspect`, `test`, or `compare` mode. It
uses the CLI's existing connection lifecycle, automation safety validation,
artifact redaction, reporting, and exit codes.

## Example

```yaml
permissions:
  contents: read

steps:
  - uses: actions/checkout@v4
    with:
      persist-credentials: 'false'
  - uses: actions/setup-node@v4
    with:
      node-version: 22
  - id: acl
    uses: ./.github/actions/agent-contract-lab
    with:
      mode: inspect
      config: fixtures/good-server/stdio.json
      safety-mode: dry-run
      static-only: 'true'
      fail-on: high
  - uses: actions/upload-artifact@v4
    if: always() && steps.acl.outputs.artifact-path != ''
    with:
      name: agent-contract-lab
      path: ${{ steps.acl.outputs.artifact-path }}
```

All caller-provided paths are relative to `github.workspace`. The Action
resolves existing inputs to real paths, rejects symbolic links and paths that
escape the workspace, and writes results into a new private artifact
directory. Action-owned install and build files come from
`github.action_path`, so the same Action works when referenced from a separate
checked-out Action repository.

## Inputs and outputs

`mode` accepts `inspect`, `test`, or `compare`. `config` names the server
configuration used by `inspect` or the project configuration used by `test`.
`suite` optionally overrides the project task suite. `baseline` and `current`
are required for `compare`. `fail-on` controls the inspection threshold.

Automation accepts only `dry-run`, `mock`, `sandbox`, or `deny`;
`require-confirmation` is rejected. In `test` mode, `safety-mode` must match
the validated project configuration and the Action invokes `acl test
--automation`. The CLI may reject `mock` or `sandbox` unless the checked-out
version can validate the required trusted isolation evidence.

`static-only: 'true'` requires `mode: inspect`. It is the recommended no-key
path: the Action receives no credential input and needs no model or server
credential when the inspected fixture or server is local.

The checked-in example also demonstrates no-key `test` and `compare` modes
with the deterministic planner, supplied local fixture project, and checked-in
fixture baselines. The Action invokes each dynamic inspect/test/compare command
once; inspect and compare ask that one CLI invocation to emit Markdown and a
redacted JSON artifact together, keeping exit status and evidence aligned.

The outputs are:

- `exit-code`: the underlying mode command's documented ACL exit code.
- `report-path`: a Markdown report appended to `GITHUB_STEP_SUMMARY`.
- `artifact-path`: an uploadable redacted JSON artifact. Inspection findings
  cross the CLI's configured-value redaction boundary, test artifacts cross
  its run-aware redaction boundary, and compare inputs must already be
  redacted persisted artifacts. The Action creates output files exclusively
  and rejects symbolic links instead of following them.

Compare summaries are generated from the comparison itself and show
comparison deltas, breaches, newly failing tasks, and fixed tasks. They are not
summaries of only the current run.

## Security

Grant least privilege, normally only `contents: read`. The Action has no
credential input and does not need `id-token`, package, deployment, or
repository write permissions. Do not add credentials to configuration files,
task identifiers, or classification fields. Review redacted artifacts before
sharing because ACL cannot recognize a secret it was never given.

Do not run the Action against production endpoints or grant a configured
server production write authority. ACL blocks operations it classifies as
dangerous, but a user-supplied stdio process and a remote server remain outside
the Action's trust boundary. Use only dry-run, trusted local mock, proven
sandbox, or deny configurations.

Workflows triggered by a pull request from a fork do not receive repository
secrets. Prefer the credential-free `static-only` job for fork pull requests.
Never switch to `pull_request_target` merely to expose secrets to untrusted
code; run credentialed checks only after trusted review in a separate
environment with explicit policy.

## Release versioning

For local development, reference `./.github/actions/agent-contract-lab`. For
reuse from another repository, pin the Action to a full commit SHA. Maintainers
may publish an immutable release tag after the matching CLI and Action commit
has passed acceptance validation, then move only a documented major tag for
compatible updates. Do not claim a marketplace release until the tag is
actually pushed and published.
