# Environment and configuration

| Variable | Type / default | Purpose | Classification |
| --- | --- | --- | --- |
| `APP_PORT` | Integer / 4317 | Local HTTP port | Public configuration |
| `APP_DATA_DIR` | Path / .data | Persistent SQLite and workspace root | Local data |
| `APP_HOST` | Address / 127.0.0.1 | HTTP bind address | Security boundary |
| `CI` | Boolean / unset | Test runner environment | Public configuration |
| `BROWSER_TEST_PORT` | Integer / 4327 | Isolated browser test server | Test-only configuration |
| `BROWSER_TEST_CHANNEL` | chrome or unset | Use preinstalled CI Chrome | Test-only configuration |
| `APP_PROVIDER` | replay or native / replay | Select the explicit provider | Security boundary |
| `APP_ADMIN_PASSWORD` | Secret / required in native | Provision protected administrator | Parent-only credential |
| `APP_EVAL_PASSWORD` | Secret / native eval only | Fixed evaluation account password | Parent-only credential |
| `AGENT_EVAL_RESET_SECRET` | Secret / unset | Enable fixed-slot reset and leases | Parent-only capability |
| `AGENT_GATEWAY_URL` | URL / required in native | Bifrost `/openai/v1` base | Deployment configuration |
| `AGENT_GATEWAY_KEY` | Secret / required in native | Authorize parent-to-gateway calls | Never passed to Codex |
| `CODEX_MODEL` | String / required in native | Provider-prefixed quality model | Model configuration |
| `CODEX_FAST_MODEL` | String / unset | Optional fast scene model | Model configuration |
| `MODEL_INPUT_COST_PER_MILLION` | Nonnegative number / unset | Uncached input rate | Pricing provenance |
| `MODEL_CACHED_INPUT_COST_PER_MILLION` | Nonnegative number / unset | Cached input rate | Pricing provenance |
| `MODEL_OUTPUT_COST_PER_MILLION` | Nonnegative number / unset | Output rate | Pricing provenance |
| `MODEL_PRICING_CURRENCY` | CNY or USD / CNY | Unit of complete pricing rates | Pricing provenance |
| `MODEL_BILLING_PROVIDER` | opencode-go or unset | Trust the configured Go sidecar billing | Parent-only provenance configuration |
| `OTEL_TRACES_URL` | URL / unset | Optional OTLP HTTP receiver | Observation configuration |
| `OTEL_INGEST_TOKEN` | Secret / unset | Authenticate parent-to-Collector export | Never passed to Codex |
| `PATH` | Inherited path | Native executable lookup environment | Allowlisted runtime variable |
| `DATABASE_URL` | Never forwarded | Assert credential absence in child | Parent-only credential |
| `NODE_OPTIONS` | Never forwarded | Prevent inherited Node injection | Forbidden runtime variable |
| `OPENCODE_API_KEY` | Secret / required for Go | Real vendor key in egress service | Parent-side secret |
| `OPENCODE_GO_URL` | URL / approved Go endpoint | Go inference base URL | Security boundary |
| `GATEWAY_PORT` | Integer / 18080 | Egress listener port | Public configuration |
| `GATEWAY_HOST` | Address / 127.0.0.1 | Egress listener interface | Security boundary |
| `GATEWAY_MAX_REQUEST_BYTES` | Integer / 1 MiB; cap 32 MiB | Bounded model request body | Capacity boundary |
| `GATEWAY_MAX_CONCURRENT` | Integer / 8; cap 32 | Active authenticated requests | Capacity boundary |

| `EVAL_APP_URL` | URL / unset | Native application under evaluation | Operator configuration |
| `EVAL_SLOT_PASSWORD` | String / unset | Fixed evaluation-account login | Secret |
| `EVAL_AGENT_VARIANT` | String / unset | Server-approved agent version | Public configuration |
| `EVAL_JUDGE_URL` | URL / unset | Judge Chat Completions gateway | Operator configuration |
| `EVAL_JUDGE_API_KEY` | String / unset | Judge gateway credential | Secret |
| `EVAL_JUDGE_MODEL` | String / unset | Exact judge model | Public configuration |
| `EVAL_JUDGE_MODEL_REVISION` | String / unset | Expected gateway response fingerprint | Public configuration |
| `EVAL_JUDGE_REVISION_POLICY` | Policy / response-revision | Strict response or explicit Go catalog attestation | Operator configuration |
| `EVAL_JUDGE_CATALOG_BASE_URL` | URL / unset | Catalog sidecar base matching trusted gateway | Operator configuration |
| `EVAL_MODEL_URL` | URL / unset | Offline DSPy model gateway | Operator configuration |
| `EVAL_MODEL_API_KEY` | String / unset | Offline DSPy model credential | Secret |
| `EVAL_TRIAGE_REVISION_THRESHOLD` | Positive integer / 3 | Auto-enqueue task into triage when revision count meets threshold | Flywheel triage policy |
| `EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD` | Number in (0, 1] / 0.35 | Auto-enqueue task into triage when adoption edit distance exceeds threshold | Flywheel triage policy |
| `EVAL_POSITIVE_SAMPLE_RATE` | Number in [0, 1] / 0 | Deterministic stratified sampling rate for completed tasks without negative signals (disabled by default) | Flywheel triage policy |

The MVP is a local replay application. Its demo accounts are demonstration data. No external model key is required or consumed.

Node.js 24 is required for the built-in SQLite implementation. Browser tests use the exact locked Playwright version. Workspaces, local credentials and generated evidence are ignored by Git.

The data service accepts its PostgreSQL pool, node role, shared instance ID and current shard/control epochs as constructor options. It does not read a hidden database URL or create production owners automatically. See [database contracts](db-schema-and-sharding.md) and [service options](rollout-services.md).

`BROWSER_TEST_CHANNEL=chrome` selects the preinstalled Chrome browser in CI; local macOS uses Chrome by default. No model key is involved.

Native details and unknown-price behavior are listed in [runtime-observability.md](runtime-observability.md). The native child receives an explicit runtime environment, not the parent's full environment. Gateway and account credentials remain in the parent.
Go inference defaults to `https://opencode.ai/inference/go/openai/v1`. The gateway validates that exact HTTPS endpoint and model. Its public model catalog maps to the separate official `/inference/go/v1/models` endpoint. Credentials are never included in health, model metadata or receipts. See [Go setup](../guides/opencode-go.md).

Live evaluation and DSPy compilation require explicit configuration. The shipped fixtures do not need these keys. Missing live variables cause failure, rather than a successful skipped stage. Credentials remain in the process environment and are excluded from report fields.

Catalog attestation accepts the exact official Go HTTPS base, or an explicitly configured Go sidecar with the same judge/catalog bases as `AGENT_GATEWAY_URL` and `MODEL_BILLING_PROVIDER=opencode-go`. It never takes an endpoint from task input. With this policy, `EVAL_JUDGE_MODEL_REVISION` is the catalog canonical ID. With the default policy, it remains the response fingerprint. See [ADR-0006](../adr/0006-go-catalog-attested-judge-identity.md).
## Integrated deployment variables

| Variable | Type / default | Purpose | Boundary |
| --- | --- | --- | --- |
| `APP_STORAGE` | sqlite or postgres / sqlite | Select factual data service | Deployment configuration |
| `APP_PLATFORM_INSTANCE_ID` | UUID / generated | Durable data-plane identity | Deployment configuration |
| `APP_TOKEN_LIMIT` | Positive integer / 1000000 | Daily UTC token dispatch budget | Server policy |
| `LIVE_APP_URL` | URL / local port 4317 | Opt-in native workflow receipt | Operator configuration |
| `APP_DATA_VOLUME` | Volume name / eval-trace-app-data | Durable application storage | Operator configuration |
| `DATABASE_RUNTIME_PASSWORD` | Secret / generated | Restricted PostgreSQL login | Bootstrap-only secret |
| `POSTGRES_PASSWORD` | Secret / generated | One-shot migrations and Langfuse DB | Administrator secret |
| `POSTGRES_HOST` | Host / postgres | One-shot bootstrap database | Operator configuration |
| `LANGFUSE_PUBLIC_KEY` | Credential / generated | Observation project identity | Parent credential |
| `LANGFUSE_SECRET_KEY` | Secret / generated | Observation API authorization | Parent secret |
| `LANGFUSE_OTEL_BASIC_AUTH` | Secret / generated | Collector exporter authorization | Collector secret |
| `LANGFUSE_BASE_URL` | URL / local Langfuse | Observation acceptance | Operator configuration |

Compose additionally uses `REDIS_PASSWORD`, `CLICKHOUSE_PASSWORD`, `MINIO_ROOT_PASSWORD`, `LANGFUSE_NEXTAUTH_SECRET`, `LANGFUSE_SALT`, `LANGFUSE_ENCRYPTION_KEY`, `LANGFUSE_REVIEWER_PASSWORD`, `BIFROST_ADMIN_PASSWORD` as generated credentials. `LANGFUSE_PORT` and `BIFROST_PORT` select loopback listeners. See the [stack guide](../guides/run-local-stack.md).

`SHADOW_OWNER_ID` is a generated dedicated UUID with a PostgreSQL shadow mapping and a native read-only tool inventory. `LANGFUSE_ANNOTATION_QUEUE_ID` and `LANGFUSE_SCORE_CONFIG_ID` are verified remote resources written by the setup command. `LANGFUSE_SETUP_BASE_URL` optionally selects an operator's localhost setup endpoint.

## Live evaluation admission

`APP_CALIBRATION_FILE`, `APP_RUBRIC_FILE`, `APP_LIVE_DATASET_FILE` and `APP_BASELINE_FILE` are operator-controlled paths inside the app container. They provide live calibration, rubric, human-reviewed cases and a bound baseline receipt. `EVAL_BASELINE_VARIANT` and `EVAL_CANDIDATE_VARIANT` select registered versions; their defaults are the version catalogue's stable and candidate. File locations and credentials are never accepted in an evaluation POST body.

Native Go jobs use the configured parent gateway and an explicit catalogue-attested revision policy. Before/after proofs must match the admitted calibration identity. The general CLI retains response-revision as its default. Images can be exercised by native repeated L1 trials; an image-semantic text-only judge fails with IMAGE_JUDGE_CAPABILITY_REQUIRED. Missing human gold keeps L2/L3 unavailable before spending model quota.

`APP_EVAL_TRIAL_TIMEOUT_MS` sets the total native evaluation trial budget (default 480000 ms for both workflow steps). Fixed-slot leases renew every 60 seconds; a lost lease aborts the trial. Each native step keeps its own finite timeout.
