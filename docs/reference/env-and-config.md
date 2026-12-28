# Environment and configuration

Start Eval Trace with no environment file on `127.0.0.1:4317`, then opt into live execution, calibrated judging, optional OTEL/Langfuse delivery, or external agents as needed. All durable application state uses built-in `node:sqlite` under `.data/`. No external database, Python runtime, or container service is configured.

| Tier | Mode | What it enables |
| --- | --- | --- |
| Tier 0 | Zero-config local Replay | Deterministic replay, `app/agents/`, `.data/eval-trace.sqlite`, and demo users |
| Tier 1 | Live Codex Harness | Native macOS or Linux execution with Gateway Tap composition, TTFT, token receipts, and optional priced cost |
| Tier 2 | Calibrated L2 Judge and optional OTEL | Binary judge calibration, local L2/L3 preflight, and optional Langfuse score/queue delivery |
| Tier 3 | BYO External Agent and Custom Pack | External agent transport, pack upgrade comparisons, and Feishu team adapter |

> [!IMPORTANT]
> Keep credentials in the parent shell or a protected, ignored `.env`. Never store them in Agent Packs or reports.

## Tier 0 — zero-config local Replay

Run `npm ci && npm start` with **zero environment variables**. The server listens on `127.0.0.1:4317`, mounts `app/agents/`, uses deterministic replay, and creates `.data/eval-trace.sqlite`. Demo users are `alice`, `bob`, and `admin` with `local-demo`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_PROVIDER` | `native` when all three gateway variables exist, otherwise `replay` | Explicitly select `replay`, `native`, or `external` |
| `APP_STORAGE` | `sqlite` | Optional storage assertion; any other value fails startup |
| `APP_DATA_DIR` | `.data` | Local SQLite and owner workspaces; one serving process per directory |
| `APP_HOST` | `127.0.0.1` | HTTP bind address |
| `APP_PORT` | `4317` | HTTP port |
| `APP_AGENT_DIR` | `app/agents/` | Standalone declarative pack or versioned catalogue root |
| `APP_TOKEN_LIMIT` | `1000000` | Daily UTC dispatch token limit |
| `APP_REVIEWER_PASSWORD` | unset | Optional reviewer-only login. Supply a distinct `APP_ADMIN_PASSWORD` too, each 16–512 characters. Use a fresh non-demo data directory. |
| `APP_ADMIN_PASSWORD` | `local-demo` on loopback | Required at 16–512 characters for all non-loopback listeners, including replay. Use a fresh directory for provisioned accounts. |
| `EVAL_TRACE_INGEST_KEY` | Unset | Optional write-only bearer secret for both trace intake routes. Use 24–512 characters without whitespace. |
| `EVAL_TRACE_RETENTION_DAYS` | 30 | Maximum age in days for unpinned traces, from 1 to 36500 |
| `EVAL_TRACE_MAX_TRACES` | 50000 | Target trace count, from 1 to 10000000. Pinned traces can exceed the target. |

During the first upgrade of an existing database, the server writes a private SQLite snapshot next to it at `eval-trace.sqlite.pre-v2.bak`. Keep the backup private. Stop the application before restoring the complete data directory into a separate location. Start the [archived version](../adr/0006-generic-core-and-react-ui.md) there with the snapshot as `eval-trace.sqlite` and no stale WAL or SHM files.

Trace retention runs every five minutes and removes at most 500 old or excess traces per pass. Dataset references, experiment trials and pending reviews protect their source traces. Retention covers the trace index and its spans and scores. Original workflow turns, archived tables and backup files have separate lifetimes.

Triage samples 10% of clean completions in each stratum by default. Invalid values stop startup. The corresponding `createApplication({triage})` options take precedence over the environment.

| Variable | Default | Option and range |
| --- | --- | --- |
| `EVAL_TRIAGE_REVISION_THRESHOLD` | `2` | `revisionThreshold` from 1 to 10 revisions, inclusive |
| `EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD` | `0.30` | `editDistanceThreshold` greater than 0 and at most 1 |
| `EVAL_POSITIVE_SAMPLE_RATE` | `0.10` | `positiveSampleRate` from 0 to 1 per stratum. Set to `0` to disable automatic sampling |

Local test harnesses additionally read `BROWSER_TEST_PORT` (default `4327`), optional `BROWSER_TEST_CHANNEL`, and `CI`. Leaving the channel unset uses Playwright’s managed Chromium on every platform. Application runtime does not require them. A second process on one data directory fails with `APP_DATA_DIR_BUSY`.

## Tier 1 — live Codex Harness

Set these three variables together to auto-select native mode on macOS or Linux.

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_GATEWAY_URL` | None | Compatible authenticated OpenAI Responses gateway base URL |
| `AGENT_GATEWAY_KEY` | None | Parent-held gateway credential; never forwarded into workspaces |
| `CODEX_MODEL` | None | Quality-scene model ID accepted by the gateway |
| `CODEX_FAST_MODEL` | None | Optional fast-scene model ID |

Native execution uses the pinned Codex harness, current OS user, read-only sandbox, and short-lived loopback capability. The parent offers controlled reads and records Gateway Tap composition, TTFT, and token receipts. The child receives `PATH` for executable lookup. `NODE_OPTIONS` is not forwarded.

For priced evidence, set all three rates together.

| Variable | Default | Purpose |
| --- | --- | --- |
| `MODEL_INPUT_COST_PER_MILLION` | None | Uncached input token rate |
| `MODEL_CACHED_INPUT_COST_PER_MILLION` | None | Cached input token rate |
| `MODEL_OUTPUT_COST_PER_MILLION` | None | Output token rate |
| `MODEL_PRICING_CURRENCY` | `CNY` | Currency shared by all rates; native pricing supports `CNY` or `USD` |

Incomplete rates leave cost unknown and fail priced comparisons. Cost is `(uncached input × input rate + cached input × cached rate + output × output rate) / 1,000,000`. See [runtime observations](runtime-observability.md).

## Tier 2 — calibrated L2 Judge and optional Langfuse OTEL

### Local request scoring

Set `EVAL_TRACE_LOCAL_JUDGE` to an operator-owned JSON file to enable [per-reply scoring](request-traces.md#score-a-delivered-reply-locally). The default is off. Use a loopback Ollama installation with cloud features disabled. This diagnostic uses no gateway credentials and does not publish a calibration.

### Binary judge and live evaluation

The [calibration API](evaluation-api.md) uses the three explicit server settings `EVAL_JUDGE_URL`, `EVAL_JUDGE_API_KEY` and `EVAL_JUDGE_MODEL`. Keep credentials on the server. With any setting absent, you can still import an offline report for inspection. A published calibration binds its rubric to the model and revision. It takes precedence over file-based calibration in the running console. The separate live dataset and baseline are still required for release checks.

| Variable | Default | Purpose |
| --- | --- | --- |
| `EVAL_JUDGE_URL` | None | Chat Completions judge gateway |
| `EVAL_JUDGE_API_KEY` | None | Judge credential |
| `EVAL_JUDGE_MODEL` | None | Exact judge model ID |
| `EVAL_JUDGE_MODEL_REVISION` | Judge model ID | Expected response revision or declared model ID |
| `EVAL_JUDGE_REVISION_POLICY` | `response-revision` with explicit revision, otherwise `declared-model` | Revision evidence policy |
| `EVAL_APP_URL` | `http://127.0.0.1:4317` for live-job config | Remote application under evaluation |
| `EVAL_AGENT_VARIANT` | None | Trusted variant for standalone runner trials |
| `EVAL_SECURITY_PLAN` | None | Trusted JSON file for a [live security run](cli-commands.md), or `example` for the bundled demonstration |
| `EVAL_BASELINE_VARIANT` | Catalogue stable | Trusted live baseline variant |
| `EVAL_CANDIDATE_VARIANT` | Catalogue candidate | Trusted live candidate variant |
| `APP_CALIBRATION_FILE` | None | Operator-owned live calibration artifact |
| `APP_RUBRIC_FILE` | None | Binary rubric JSON with ID, version, instruction |
| `APP_LIVE_DATASET_FILE` | None | Human-reviewed release dataset, separate from calibration |
| `APP_BASELINE_FILE` | None | Bound prior baseline receipt used for admission |
| `APP_EVAL_TRIAL_TIMEOUT_MS` | `480000` | Whole live trial timeout |
| `APP_EVAL_STABILITY_TRIALS` | `3` | Planned L3 trials per case and arm, an integer from 1 to 100. A change requires a fresh run. |
| `EVAL_TRIAL_TIMEOUT_MS` | `180000` for `eval:compare` | Whole `eval:compare` trial timeout, including all workflow steps; accepts 1,000–3,600,000 ms |

`JUDGE_BASE_URL`, `JUDGE_API_KEY`, `JUDGE_MODEL`, `JUDGE_MODEL_REVISION`, and `JUDGE_REVISION_POLICY` are accepted aliases in the calibration and comparison clients. Prefer the `EVAL_JUDGE_*` names for a single consistent deployment contract.

Run `npm run eval:calibrate` for the `N>=50`, class, two-order, TPR/TNR calibration gate. Run `npm run eval:preflight` to validate local L2/L3 admission without network calls. Keep evidence file paths and credentials in trusted bootstrap configuration. They are never accepted as evaluation POST fields. See [evaluation jobs](evaluation-jobs.md).

### Optional OTEL/Langfuse delivery

| Variable | Default | Purpose |
| --- | --- | --- |
| `OTEL_TRACES_URL` | None | OTLP HTTP receiver URL |
| `OTEL_INGEST_TOKEN` | None | Parent-held bearer token for a protected receiver |
| `LANGFUSE_BASE_URL` | `http://127.0.0.1:3000` | Langfuse API base URL |
| `LANGFUSE_OTEL_BASIC_AUTH` | None | Base64 Basic credential held by parent |
| `LANGFUSE_ANNOTATION_QUEUE_ID` | None | Verified review queue ID; enables the outbox transport |
| `LANGFUSE_PUBLIC_KEY` | None | Setup alternative to Basic auth |
| `LANGFUSE_SECRET_KEY` | None | Setup alternative to Basic auth |
| `LANGFUSE_SETUP_BASE_URL` | Langfuse base URL | Setup API endpoint override |
| `LANGFUSE_PORT` | `3030` for localhost setup | Setup URL port fallback |
| `LANGFUSE_SCORE_CONFIG_ID` | None | Score configuration written/read by setup |

`npm run observability:prepare` uses a protected `.env` to verify optional score and queue configuration. Replay and all local evaluation gates need none of these services. Delivery semantics are documented in [the badcase guide](../guides/deliver-badcases-reliably.md).

## Tier 3 — BYO External Agent and Custom Pack

Set `APP_AGENT_DIR` to a pack or catalogue and `APP_PROVIDER=external`, then choose exactly one transport.

| Variable | Default | Contract |
| --- | --- | --- |
| `EXTERNAL_AGENT_URL` | None | HTTPS or loopback HTTP JSON POST endpoint |
| `EXTERNAL_AGENT_CMD` | None | Shell command reading one JSON line on stdin and writing one JSON line on stdout |
| `EXTERNAL_AGENT_TIMEOUT_MS` | `180000` | Per external agent call timeout; accepts 1,000–1,500,000 ms. In `eval:compare`, also sets the default whole-trial budget to this value times the workflow steps and dataset revision rounds, capped at 3,600,000 ms |
| `APP_AGENT_DIR` | `app/agents/` | Trusted role, skills, workflow, versions, and hashes sent to the external agent |

- Requests contain `{prompt,step,stepConfig,revision,attachments,agent,ownerId,threadId,taskId}`.
- Responses contain nonempty `text` with optional `tools`, `usage`, and `telemetry`.
- External usage is marked `external-agent`. Missing usage leaves cost unavailable.
- CLI children run in a temporary directory without gateway or administrator credentials.

Use `npm run eval:pack-upgrade -- --baseline-dir ./v1 --candidate-dir ./v2 --dataset ./cases.json --provider external` for the isolated comparison. Follow the [30-minute BYO guide](../guides/byo-agent-and-pack-upgrade.md) and [command reference](cli-commands.md) for all flags.

### Feishu team adapter

`scripts/feishu-team-adapter.mjs` reads one JSON line from stdin and writes one JSON line to stdout. Replay is the default and does not call a model. Live mode is for a local checkout of the sibling static-page team.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FEISHU_TEAM_EVAL_MODE` | `replay` | `replay` loads checked-in fixtures; `live` runs the sibling repository |
| `FEISHU_TEAM_REPO` | None | Sibling repository root for live mode, and an optional real-contract cross-check during replay |
| `FEISHU_TEAM_REPO_BEFORE` | None | Optional root for agent version `1.0.0` when it differs from `FEISHU_TEAM_REPO` |
| `FEISHU_TEAM_KEEP_WORKSPACE` | unset | Set to `1` to keep the live workspace after walkthrough or failure |
| `FEISHU_TEAM_MODEL_BASE_URL` | None | Live model base URL; falls back to `MODEL_BASE_URL` |
| `FEISHU_TEAM_MODEL_API_KEY` | None | Live model credential; falls back to `MODEL_API_KEY`. Never written to stdout |
| `FEISHU_TEAM_MODEL_NAME` | None | Live model name; falls back to `MODEL_NAME` |
| `MODEL_BASE_URL` | None | Fallback live model base URL copied into the sibling process |
| `MODEL_API_KEY` | None | Fallback live model credential. Never written to stdout |
| `MODEL_NAME` | None | Fallback live model name copied into the sibling process |
