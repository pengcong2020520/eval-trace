# Environment and configuration

The default `npm start` run needs no environment file, model key or external service. It stores application state and flywheel facts in `node:sqlite` under `.data/`.

| Variable | Default | Required when | Purpose |
| --- | --- | --- | --- |
| `APP_PROVIDER` | `replay` | Always | Select `replay` or `native` |
| `APP_STORAGE` | `sqlite` | Only when explicitly set | Accepts `sqlite` only; any other value fails startup |
| `APP_DATA_DIR` | `.data` | Always | Local SQLite and owner workspace directory |
| `APP_AGENT_DIR` | `app/agents/` | Custom agent pack | External declarative Agent Pack or catalogue root |
| `APP_HOST` | `127.0.0.1` | Always | HTTP bind address |
| `APP_PORT` | `4317` | Always | HTTP port |
| `APP_TOKEN_LIMIT` | `1000000` | Always | Daily UTC dispatch token limit |
| `APP_ADMIN_PASSWORD` | None | Native mode | Admin password, 16–512 characters |
| `APP_EVAL_PASSWORD` | None | Native fixed-slot evaluation | Password distinct from admin |
| `AGENT_EVAL_RESET_SECRET` | None | Native fixed-slot evaluation | Reset and lease capability |
| `AGENT_GATEWAY_URL` | None | Native mode | Compatible authenticated model gateway base URL |
| `AGENT_GATEWAY_KEY` | None | Native mode | Parent-held gateway credential |
| `CODEX_MODEL` | None | Native mode | Configured quality model ID |
| `CODEX_FAST_MODEL` | None | Fast scene | Optional fast model ID |
| `MODEL_BILLING_PROVIDER` | None | Go billing | `opencode-go` for trusted Go metadata |
| `MODEL_INPUT_COST_PER_MILLION` | None | Local price calculation | Uncached input rate |
| `MODEL_CACHED_INPUT_COST_PER_MILLION` | None | Local price calculation | Cached input rate |
| `MODEL_OUTPUT_COST_PER_MILLION` | None | Local price calculation | Output rate |
| `MODEL_PRICING_CURRENCY` | `CNY` | Local price calculation | Currency for all three rates |
| `OTEL_TRACES_URL` | None | Remote observation delivery | OTLP HTTP receiver URL |
| `OTEL_INGEST_TOKEN` | None | Protected OTLP receiver | Parent-held bearer token |
| `LANGFUSE_BASE_URL` | `http://127.0.0.1:3000` | Langfuse outbox delivery | Langfuse API base URL |
| `LANGFUSE_OTEL_BASIC_AUTH` | None | Langfuse outbox delivery | Base64 Basic credential held by parent |
| `LANGFUSE_ANNOTATION_QUEUE_ID` | None | Langfuse outbox delivery | Verified review queue ID |

Set all three model rates together; incomplete pricing leaves cost unknown. The native child receives a short-lived loopback capability, not `AGENT_GATEWAY_KEY` or `OTEL_INGEST_TOKEN`. `PATH` is passed through for native executable lookup. `NODE_OPTIONS` is not forwarded.

## Optional Go gateway

| Variable | Default | Required when | Purpose |
| --- | --- | --- | --- |
| `OPENCODE_API_KEY` | None | Running the Go gateway | Upstream vendor key |
| `OPENCODE_GO_URL` | Official Go endpoint | Go gateway override | Approved Go inference base |
| `GATEWAY_HOST` | `127.0.0.1` | Go gateway | Listener interface |
| `GATEWAY_PORT` | `18080` | Go gateway | Listener port |
| `GATEWAY_MAX_REQUEST_BYTES` | 1 MiB | Go gateway | Request body bound, capped at 32 MiB |
| `GATEWAY_MAX_CONCURRENT` | 8 | Go gateway | Active request bound, capped at 32 |

See [Go setup](../guides/opencode-go.md). A live Go probe needs `LIVE_APP_URL` (default `http://127.0.0.1:4317`) and the native `APP_ADMIN_PASSWORD`.

## Live evaluation and judge

| Variable | Default | Required when | Purpose |
| --- | --- | --- | --- |
| `EVAL_APP_URL` | None | Remote native evaluation | Application under test |
| `EVAL_SLOT_PASSWORD` | None | CLI fixed-slot trials | Evaluation login |
| `EVAL_AGENT_VARIANT` | None | Explicit variant trial | Trusted catalogue version |
| `EVAL_JUDGE_URL` | None | L2 judge | Chat Completions gateway |
| `EVAL_JUDGE_API_KEY` | None | L2 judge | Judge credential |
| `EVAL_JUDGE_MODEL` | None | L2 judge | Exact model ID |
| `EVAL_JUDGE_MODEL_REVISION` | None | L2 judge | Expected response fingerprint or catalog ID |
| `EVAL_JUDGE_REVISION_POLICY` | `response-revision` | Catalog attestation | Judge identity policy |
| `EVAL_JUDGE_CATALOG_BASE_URL` | None | Catalog attestation | Trusted catalog sidecar base |

The native application also reads `APP_CALIBRATION_FILE`, `APP_RUBRIC_FILE`, `APP_LIVE_DATASET_FILE`, `APP_BASELINE_FILE`, `EVAL_BASELINE_VARIANT`, `EVAL_CANDIDATE_VARIANT` and `APP_EVAL_TRIAL_TIMEOUT_MS`. These select operator-owned evidence and trusted versions; no file path or credential is accepted in an evaluation POST body. Trial timeout defaults to 480000 ms. See [evaluation jobs](evaluation-jobs.md) and [evaluation artifacts](evaluation-artifacts.md).

## External Langfuse setup and test

`npm run observability:prepare` reads a protected `.env` and verifies or creates the score configuration and queue. It accepts `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` as an alternative to `LANGFUSE_OTEL_BASIC_AUTH`. `LANGFUSE_SETUP_BASE_URL` selects its API endpoint; otherwise `LANGFUSE_PORT` defaults to 3030 for localhost setup. The resulting `LANGFUSE_SCORE_CONFIG_ID` and `LANGFUSE_ANNOTATION_QUEUE_ID` are written to that protected file.

`BROWSER_TEST_PORT` defaults to 4327 for an isolated browser test server. `BROWSER_TEST_CHANNEL=chrome` selects CI's installed Chrome; local tests use the configured Playwright browser. `CI` is read by the test runner. The application accepts only local filesystem data directories; concurrent processes on one directory fail with `APP_DATA_DIR_BUSY`.
