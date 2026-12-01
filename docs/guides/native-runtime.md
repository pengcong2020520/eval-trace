# Run the native Codex adapter

> **Audience**: Engineers validating the native runtime<br>
> **Time**: About 10 minutes after the first image download<br>
> **Prerequisites**: Node.js 24, Docker, and the locked npm dependencies<br>
> **Result**: Native protocol and Linux isolation receipts, without paying for model calls

The replay workbench remains the first step. This guide answers the next question: does the harness operate the real Codex process safely, even when a provider disconnects or a tenant submits a forged identity?

## Verify before adding a model key

```bash
npm ci
node --test tests/native.integration.test.mjs tests/observability.test.mjs
node scripts/runtime-docker.mjs
```

The native tests use the official `@openai/codex` binary at version `0.154.0`. A handwritten Responses server supplies protocol frames. Codex itself performs the tool exchange, maintains native history, resumes a thread and switches configured models. The test server is a fixture; its answers establish protocol behavior, not model quality.

The Docker command builds [the test image](../../tests/fixtures/native.Dockerfile), creates an internal network and runs the same native tests under restricted Linux capabilities. It then checks actual uid/gid values, tenant file access, read-only inputs, create-only output calls and denied public-network access. The receipt is written to `artifacts/native-runtime-docker.json`.

On macOS, the Linux-specific test is explicitly skipped by `node --test`. Its Docker run is required evidence; a local skip does not establish isolation.

## Understand the boundaries

✅ **Out-of-the-Box**: The offline native protocol fixtures, exact-turn capability Tap, deep/streaming redaction and bounded observation export are implemented and tested.

🔌 **Bring-Your-Own-Infra**: A live Bifrost gateway, its upstream model key, model pricing and remote telemetry must be supplied and verified separately.

🗺️ **Reference Pattern**: The test image demonstrates the Linux boundary. Application deployment, gateway egress topology and public-domain operations use the platform's deployment configuration.

The provider keeps one process and one history home per owner. A version change closes the old process at an idle boundary before starting the next one. It never creates a second version process for that owner. The global limit is four.

Native tenant directories are root-owned with the owner's primary group and mode `0750`. Input files use `0440`. Codex history uses the owner's uid/gid and mode `0700`. Other tenant uids cannot traverse a known input path. The SQLite application and native-thread databases use `0600`.

The native process runs with shell, patch, image, app, plugin, hook, multi-agent and goal features disabled. The harness checks the effective feature values and `project_doc_max_bytes=0` over the actual App Server protocol before accepting a turn.

The standard tool list contains `skill_read` and authenticated-attachment `read_file`. Additional tools require explicit parent-provided specifications and a handler; callbacks receive a frozen identity and cancellation signal. There is no model-controlled owner override.

## Configure a live gateway

Use a separately provisioned data directory. Native startup rejects every existing `local-demo` password; switching a replay database to native mode requires credential rotation while retaining its user IDs.

The protected parent requires Linux, `no-new-privileges`, and only `CHOWN`, `SETUID`, `SETGID` capabilities. `DAC_READ_SEARCH` is allowed when a deployment needs it. `DAC_OVERRIDE`, `KILL`, `SYS_ADMIN` and `NET_ADMIN` are rejected.

The application container belongs to an internal network. The Bifrost gateway joins that network and a separate egress network. Only the parent receives its gateway key. Codex receives a short-lived runtime key and a loopback URL instead.

Set `APP_PROVIDER=native`, `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY`, `CODEX_MODEL` and `APP_ADMIN_PASSWORD`. The administrator password must contain 16–512 characters. When fixed evaluation slots are enabled, set a distinct `APP_EVAL_PASSWORD` and `AGENT_EVAL_RESET_SECRET`.

Bifrost's OpenAI-compatible base path is `/openai/v1`; use a provider-prefixed model such as `openai/gpt-4.1-mini`. A bare model name is not sufficient for this gateway. Configuration syntax is listed in the [runtime reference](../reference/runtime-observability.md).

> [!IMPORTANT]
> `APP_HOST=0.0.0.0` binds inside a container. Publish the application port on host `127.0.0.1` for local use. A container bind address is not a public deployment receipt.

Costs remain `null` until complete model rates are configured. A fallback to another model also leaves cost unpriced. Missing usage never becomes a zero-cost live result.

`CODEX_FAST_MODEL` enables the `fast` scene without another process. A fast scene without a configured model fails with `SCENE_UNAVAILABLE`. Quality and fast scenes share the owner's native history; their selected model and source appear in each turn's usage.

## Provision or rotate a user

The provisioning command reads a password from stdin and prints no credentials. `--replace` retains the user ID and sessions, replaces the password hash and revokes that user's existing bearer tokens.

```bash
read -rs USER_PASSWORD
printf '%s' "$USER_PASSWORD" | node scripts/runtime-user.mjs --username alice --role user
unset USER_PASSWORD
```

For an existing account, add `--replace`. Use `--data-dir` when provisioning a nondefault data directory. Passwords are hashed with a random salt; neither native subprocesses nor workspaces receive them.

## Keep fixed evaluation slots exclusive

The four evaluation accounts require both authentication and the reset capability. A runner claims `POST /eval/lease` before creating a session, resetting a workspace or dispatching a native trial. Every mutation carries `x-eval-lease-id` and `x-eval-reset-secret`.

Another lease receives `409 EVAL_LEASE_CONFLICT`. An expired lease cannot be replaced while its owner has queued or running work. Reset rejects a busy slot, clears only server-selected workspace roots and resets native thread mappings; it preserves the stable history home.

Evaluation variant overrides require the same capability and must match a configured trusted version. Ordinary accounts cannot select a version by forging `x-eval-agent-variant`.

## Diagnose a failure

An invalid runtime capability returns `401`; a valid capability without its exact active turn returns `403 TURN_INACTIVE`. Oversized request bodies are rejected before forwarding. A disconnected or incomplete model stream is recorded as an error and never accepted as a successful output.

If the native process exits after a turn was sent, the application stores `unconfirmed`. Review the workspace before an explicit retry. The harness does not silently replay an uncertain side effect.

The observation step ends before human review begins. A later step has a new trace with a link to its predecessor. Telemetry is queued with byte and record caps; exporter failures update counters without blocking the workflow.

Late hydration first uses a verified existence lookup. A supported legacy trace API can use its actual `404`; `events_only` deployments must use a verified V2 observation adapter. A legacy route returning `404` for every trace is not proof of absence. Authentication failures, rate limits and service errors remain failures for retry and diagnosis.
