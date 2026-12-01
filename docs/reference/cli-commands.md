# Commands

| Command | Result |
| --- | --- |
| `npm start` | Start the local replay workbench |
| `npm test` | Run node contract tests |
| `npm run smoke` | Boot and complete one HTTP workflow |
| `npm run test:http` | Verify feedback-to-regression E2E |
| `npm run test:browser` | Desktop and mobile browser journeys |
| `npm run eval:offline` | Run fixture-backed L1 evaluation |
| `npm run docs:check` | Links, paths, drift and Quickstart |
| `npm run test:deploy` | Boot the packaged distribution |
| `npm run test:postgres` | Create an ephemeral PostgreSQL container; verify migrations, roles, leases and accounting |
| `npm run test:gateway` | Verify Go protocol fixtures, isolation, streaming and bounds |
| `npm run gateway:start` | Start the authenticated Go egress service |
| `npm run gateway:smoke` | Make one live coding-model probe and save a sanitized receipt |
| `npm run verify` | All local merge gates |

Node test invocation uses `--test`; source syntax checks use `--check`. Playwright browser setup uses `--with-deps` in CI. These flags belong to the tools, not the application.

The replay CLI accepts `--tape-dir`, `--port` and `--host`. The offline gate accepts `--suite-file` and `--report`. Its test-only `--inject-contract-regression` option deliberately breaks the observed output and must exit with code 1.

The PostgreSQL integration uses Docker's `--rm`, `--name` and `--format` flags. They are Docker options, not application flags. It never uses an existing application database. The generated receipt is `artifacts/postgres-integration.json`.

Its source manifest uses Git's `--exclude-standard` option so ignored credentials, workspaces and generated reports stay outside the digest. The receipt separately records commit, dirty state and source-file digest.

Native runtime verification uses `node --test tests/native.integration.test.mjs tests/observability.test.mjs` and `node scripts/runtime-docker.mjs`. Docker's `--internal`, `--rm`, `--network`, `--security-opt`, `--read-only` and `--tmpfs` flags belong to that test harness. Native Codex uses its `--version` and `--listen` flags.

`node scripts/runtime-user.mjs --username alice --role user` reads a protected password from stdin. `--data-dir` selects the database directory. `--replace` rotates an existing account without changing its user ID; its previous tokens are revoked.

Provisioning flags: `--username` selects a validated account name; `--role` accepts user or admin. Passwords are never command-line arguments.
Go commands use Node's `--env-file-if-exists=.env` option. Explicit `--env-file` is also a Node option. Go configuration comes from the documented environment; it has no command-line key argument. The live probe receipt is `artifacts/go-gateway-live.json`.
