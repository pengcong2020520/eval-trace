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
| `npm run verify` | All local merge gates |

Node test invocation uses `--test`; source syntax checks use `--check`. Playwright browser setup uses `--with-deps` in CI. These flags belong to the tools, not the application.

The replay CLI accepts `--tape-dir`, `--port` and `--host`. The offline gate accepts `--suite-file` and `--report`. Its test-only `--inject-contract-regression` option deliberately breaks the observed output and must exit with code 1.
