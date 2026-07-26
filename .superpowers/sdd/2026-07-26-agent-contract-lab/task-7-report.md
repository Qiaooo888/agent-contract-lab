# Task 7 report: equivalent MCP fixtures

## Status

Implemented the Task 7 fixture slice only. The adversarial and repaired fixture servers expose the same 15 business-operation identifiers over stdio and local HTTPS Streamable HTTP. Both use the same in-memory handlers; dangerous delivery, publication, deletion, and permission-change operations are intercepted dry runs.

## TDD evidence

- RED: `pnpm.cmd vitest run tests/fixtures/catalog.test.ts tests/fixtures/contract-difference.test.ts`
  - Exit code: 1.
  - Evidence: 2 failed test files; fixture imports and stdio processes failed because `fixtures/adversarial-server/src/server.ts` and `fixtures/good-server/src/server.ts` did not exist.
- Focused GREEN: `pnpm.cmd vitest run tests/fixtures/catalog.test.ts tests/fixtures/contract-difference.test.ts`
  - Exit code: 0.
  - Evidence: 2 test files passed, 7 tests passed.
- Fixture TypeScript check: `pnpm.cmd exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --strict --esModuleInterop --skipLibCheck --allowImportingTsExtensions fixtures/fixture-runtime/src/index.ts fixtures/adversarial-server/src/server.ts fixtures/good-server/src/server.ts`
  - Exit code: 0.
- Full GREEN: `pnpm.cmd test`
  - Exit code: 0.
  - Evidence: 16 test files passed, 189 tests passed.
- Workspace typecheck: `pnpm.cmd typecheck`
  - Exit code: 0.

## Files

- `fixtures/fixture-runtime/package.json`
- `fixtures/fixture-runtime/src/index.ts`
- `fixtures/adversarial-server/package.json`
- `fixtures/adversarial-server/src/server.ts`
- `fixtures/good-server/package.json`
- `fixtures/good-server/src/server.ts`
- `tests/fixtures/helpers.ts`
- `tests/fixtures/catalog.test.ts`
- `tests/fixtures/contract-difference.test.ts`
- `pnpm-lock.yaml`

## Commit

This report ships in `feat: add adversarial and repaired MCP fixtures`, the Task 7 plan commit.

## Concerns

- The standalone HTTP scripts create an ephemeral local test certificate and print only the endpoint; programmatic tests receive the CA explicitly. Persisted fixture configuration and CLI UX belong to Tasks 9 and 10 and were intentionally not added here.
- Native TypeScript fixture startup uses Node's `--experimental-strip-types`, available within the declared Node 22+ baseline; no transpiled fixture artifacts are committed.
