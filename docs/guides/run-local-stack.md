# Run the complete local stack

> **Audience**: Operators validating one native Linux host<br>
> **Time**: About 20 minutes after image downloads<br>
> **Prerequisites**: Docker Compose, Node.js 24 and a protected Go key<br>
> **Result**: A native workflow and redacted local observation receipt

This guide is for the operator who has finished the zero-key tutorial and wants to run the native Agent on one Linux Docker host. The front door listens on localhost. A workstation deployment is useful acceptance evidence; public HTTPS, backup storage and host administration still belong to the operator.

## Prepare protected configuration

Run `node scripts/configure-local-stack.mjs` in the project. It generates missing service credentials in the ignored `.env` file, preserves existing values and sets file mode 0600. Put the Go key in `OPENCODE_API_KEY` there. Do not copy the file into a pull request.

Set these nonsecret choices in the same file:

```dotenv
APP_PROVIDER=native
APP_DATA_VOLUME=eval-trace-native-data
AGENT_GATEWAY_URL=http://go-gateway:18080/v1
CODEX_MODEL=deepseek-v4.1-flash
MODEL_BILLING_PROVIDER=opencode-go
OTEL_TRACES_URL=http://collector:4318/v1/traces
```

The app has an internal Docker network. Only the Go sidecar holds the vendor key and has model Internet access. The native child receives a short-lived loopback capability. The app's three Linux capabilities support private ownership and UID switching; they do not grant a shell tool. The front door retains `NET_BIND_SERVICE` because the pinned Caddy executable carries that file capability, even though this configuration listens on port 8080.

## Start and test

Start the observation services first:

```sh
docker compose --profile observability up -d langfuse-web langfuse-worker collector
```

This starts their PostgreSQL, Redis, ClickHouse and object-storage dependencies too. Readiness can take a few minutes on the first boot. Use `docker compose --profile observability ps` to wait for Langfuse web to report healthy, then prepare the human review queue:

```sh
node scripts/prepare-observability.mjs
docker compose --profile go --profile observability up -d --build
```

The preparation command authenticates from the protected `.env`, verifies a binary score configuration and creates or reuses the matching queue. It saves `LANGFUSE_SCORE_CONFIG_ID` and `LANGFUSE_ANNOTATION_QUEUE_ID` there with mode 0600. Rerunning it reuses those IDs; a missing configured resource or an ambiguous name stops setup instead of creating another queue. On the host it uses `http://127.0.0.1:${LANGFUSE_PORT:-3030}`; set `LANGFUSE_SETUP_BASE_URL` for a different HTTPS installation. The internal `LANGFUSE_BASE_URL` remains the app/Collector destination.

If a setup process is interrupted before releasing its lock, first verify that it has stopped, then remove `.env.observability.lock` and rerun the preparation command.

Log in at `http://127.0.0.1:4317` as admin with the generated `APP_ADMIN_PASSWORD`. For a command-line acceptance run, use `node --env-file=.env scripts/native-go-smoke.mjs`. This spends model quota and saves only a sanitized receipt in `artifacts/native-go-smoke.json`.

`node --env-file=.env scripts/observability-smoke.mjs` verifies unauthorized Collector rejection, authenticated ingestion and the actual stored, redacted V4 observation. The V4 query reads `/api/public/v2/observations`; a legacy route-level 404 does not establish a missing trace.

## Enable fenced PostgreSQL facts

Keep `APP_PLATFORM_INSTANCE_ID` and the app data volume stable. Run `docker compose --profile data run --rm --build data-init` once before selecting PostgreSQL storage. This one-shot service migrates the schema, provisions a restricted runtime principal and maps the durable account IDs. It alone receives the database administrator credential.

Set `APP_STORAGE=postgres` and `DATABASE_URL` to the restricted `eval_trace_app` login on postgres:5432/eval_trace, using `DATABASE_RUNTIME_PASSWORD` from the protected environment. Restart the app. Startup refuses a superuser connection, mismatched migrations or undelivered facts. Owner and global writes carry separate shard/control fences.

The local task journal remains durable. It feeds the data service in order, retries failures and drains before a model dispatch. A missing fact is visible as pending delivery. It never becomes a fabricated A/B sample or a successful queue acknowledgement.

## Understand billing and evidence

Go's reported cash cost and list cost use USD. Its allowance is a provider-defined quantity. Subscription allocation remains unknown. A zero marginal bill does not create a known subscription ROI.

Ordinary CI runs protocol fixtures, browser journeys and real disposable Linux/PostgreSQL tests without the Go key. Native Go and remote observation receipts are separate opt-in checks. Human judge calibration and production A/B require actual reviewed samples; the console keeps those gates closed until their evidence exists.
