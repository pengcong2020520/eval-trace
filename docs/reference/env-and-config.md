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

The MVP is a local replay application. Its demo accounts are demonstration data. No external model key is required or consumed.

Node.js 24 is required for the built-in SQLite implementation. Browser tests use the exact locked Playwright version. Workspaces, local credentials and generated evidence are ignored by Git.

The data service accepts its PostgreSQL pool, node role, shared instance ID and current shard/control epochs as constructor options. It does not read a hidden database URL or create production owners automatically. See [database contracts](db-schema-and-sharding.md) and [service options](rollout-services.md).

`BROWSER_TEST_CHANNEL=chrome` selects the preinstalled Chrome browser in CI; local macOS uses Chrome by default. No model key is involved.

Native details and unknown-price behavior are listed in [runtime-observability.md](runtime-observability.md). The native child receives an explicit runtime environment, not the parent's full environment. Gateway and account credentials remain in the parent.
Go inference defaults to `https://opencode.ai/inference/go/openai/v1`. The gateway validates that exact HTTPS endpoint and model. Its public model catalog maps to the separate official `/inference/go/v1/models` endpoint. Credentials are never included in health, model metadata or receipts. See [Go setup](../guides/opencode-go.md).

Live evaluation and DSPy compilation require explicit configuration. The shipped fixtures do not need these keys. Missing live variables cause failure, rather than a successful skipped stage. Credentials remain in the process environment and are excluded from report fields.

Catalog attestation accepts the exact official Go HTTPS base, or an explicitly configured Go sidecar with the same judge/catalog bases as `AGENT_GATEWAY_URL` and `MODEL_BILLING_PROVIDER=opencode-go`. It never takes an endpoint from task input. With this policy, `EVAL_JUDGE_MODEL_REVISION` is the catalog canonical ID. With the default policy, it remains the response fingerprint. See [ADR-0006](../adr/0006-go-catalog-attested-judge-identity.md).
