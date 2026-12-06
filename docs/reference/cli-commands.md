# Commands

| Command | Result |
| --- | --- |
| `npm start` | Start the local replay workbench |
| `npm test` | Run node contract tests |
| `npm run smoke` | Boot and complete one HTTP workflow |
| `npm run test:http` | Verify feedback-to-regression E2E |
| `npm run test:browser` | Desktop and mobile browser journeys |
| `npm run eval:preflight` | Check L2/L3 artifact admission locally with zero network/model calls |
| `npm run eval:offline` | Run fixture-backed L1 evaluation |
| `npm run eval:meta` | Run deterministic L1 doc-checks mutation self-check |
| `npm run eval:dataset` | Validate exported datasets, build leak-free DSPy splits and write versioned manifests |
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

## Evaluation commands

| Script | Flags | Result |
| --- | --- | --- |
| `app/scripts/eval-example.mjs` | None | Key-free workflow and fixture arithmetic |
| `app/scripts/eval-meta.mjs` | `--report` | Deterministic L1 doc-checks mutation self-check (100% baseline pass, 100% mutation catch) |
| `app/scripts/eval-dataset.mjs` | `--input`, `--target`, `--out-dir`, `--dataset-version`, `--split-ratios`, `--min-per-split`, `--seed`, `--validate-only` | Offline dataset validation, leakage-free DSPy splitting and versioned `dataset-manifest.json` generation |
| `app/scripts/eval-runner.mjs` | `--mode`, `--dataset`, `--repeat`, `--k`, `--timeout-ms`, `--report` | Fixed-slot HTTP trials |
| `app/scripts/eval-calibration.mjs` | `--mode`, `--input`, `--rubric`, `--model`, `--model-revision`, `--report` | Per-rubric calibration artifact |
| `app/scripts/eval-judge.mjs` | `--input`, `--rubric`, `--calibration`, `--admission`, `--report` | Two-order binary judgment |
| `app/scripts/eval-pareto.mjs` | `--input`, `--mode`, `--calibration`, `--candidate-id`, `--baseline-id`, `--report` | Strict frontier and regression gate |
| `app/scripts/eval-security.mjs` | `--mode`, `--timeout-ms`, `--report` | Boundary contracts or live redteam; explicit whole-trial budget |
| `app/scripts/eval-l3.mjs` | `--dataset`, `--report` | Native pass^3 gate |

Evaluation modes are `fixture` or `live`; security modes are `boundary` or `live`. Judge admission is `calibration` or `release`. Dataset export targets are `regression`, `calibration` or `dspy`. Live commands fail when required configuration or provenance is absent. Generated reports default to ignored `artifacts/` paths.

`app/scripts/eval-dataset.mjs` validates exported application cases offline without model calls. `--target regression` validates against `app/eval/dataset.mjs`, `--target calibration` builds a judge-pending skeleton that preserves honest `authenticated-annotation` provenance, and `--target dspy` deduplicates by normalized content fingerprint before splitting `train.jsonl`, `val.jsonl` and `holdout.jsonl` using `--split-ratios`, `--min-per-split` and `--seed`. Passing `--validate-only` verifies schema and leakage without writing files; otherwise `--out-dir` receives the target files plus a versioned `dataset-manifest.json` tagged with `--dataset-version` containing slice counts, relative file basenames and SHA-256 digests.

The offline Python tool `app/eval/dspy-opt/compile_skill.py` accepts `--mode`, `--train`, `--val`, `--holdout`, `--calibration`, `--model`, `--judge-model`, `--judge-model-revision`, `--out-program`, `--out-skill` and `--min-holdout`. Its default mode, `validate-only`, makes zero model calls and rejects output flags. `compile` requires actual model execution and a live calibration artifact.
Container acceptance uses Docker `--cap-drop`, `--cap-add` and `--mount` flags. They select the actual Linux privilege and temporary-volume boundaries. `node scripts/configure-local-stack.mjs` creates protected local stack configuration. `node scripts/docker-smoke.mjs` builds and tests a disposable replay container; `node --env-file=.env scripts/native-go-smoke.mjs` is the separate paid live native probe.

`docker compose --profile go --profile observability up -d --build` starts the local stack. `docker compose --profile data run --rm --build data-init` prepares fenced facts. `--profile`, `--build` and `-d` are Compose flags. The tested deployment is described in the [stack guide](../guides/run-local-stack.md).

`node scripts/prepare-observability.mjs` verifies or creates a compatible score configuration and review queue. The resumable `node --env-file=.env scripts/langfuse-v4-smoke.mjs --resume` uses a saved nonsecret checkpoint after asynchronous observation ingestion. `--resume` belongs to this acceptance script. `node --env-file=.env scripts/native-vision-smoke.mjs` spends Go quota to test a real PNG through native image input and asserts its color layout.

`npm run test:docker` validates the actual application image; `npm run test:backup` checks a stopped local store copy and restore. `npm run stack:configure` generates protected local configuration, and `npm run stack:observability` prepares a verified shared review queue. Distribution artifacts include the Dockerfile, Compose configuration and maintained documentation when those files are present.

The opt-in live security CLI accepts `--timeout-ms`; its report records the actual total trial budget. `node --env-file=.env app/scripts/eval-security.mjs --mode live --timeout-ms 480000` exercises generated attack cases, not human-reviewed business gold.
