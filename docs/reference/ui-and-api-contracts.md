# Local UI and HTTP contracts

## Run the console

Use Node.js 24 and run `npm ci`, then `npm start`. Startup builds the console if it is missing or the sources have changed. For frontend development run `npm run dev:web` in a second terminal. Vite proxies local API calls to port 4317. Use `npm run build:web` to replace the production assets in `app/web/dist/` directly. Browser tests and packaging rebuild those assets for you.

Open [Traces](http://127.0.0.1:4317/traces) to inspect a conversation. Use **Connect app** for a scoped key and an OTLP example, or [Sandbox](http://127.0.0.1:4317/sandbox) to run a recorded sample without an account at a model provider. A local demo fills the sign-in form and waits for you to submit it. Preprovisioned environments start with empty fields.

The trace list loads at most 200 rows per request. Select a row to see the response and evaluation layers. Open **Spans** for timing and payloads, then **Copy link** to share a location with someone who already has access. **Add to dataset** and **Queue review** act on the selected span in this view and on the whole trace in the conversation view. Unscored layers and missing timestamps stay empty.

The Node service returns one browser application for the six [console routes](console-controls.md#access-and-navigation). `GET /traces` with an HTML Accept header loads the console. API clients should use `/api/v1/traces` for search and detail. Requests to `/traces?threadId=…` without an HTML Accept header retain the authenticated session response.

## Trace ingestion and lookup

Use an administrator session to create a key with `POST /api/v1/keys`. Send a name, an array of scopes and optionally an absolute `expiresMs`. Copy the returned `secret` once. `GET /api/v1/keys` shows prefixes and usage, and `DELETE /api/v1/keys/:id` revokes a key. The server stores its digest. Supply the secret in the Authorization Bearer header. A key cannot act as a user session, manage keys, control releases or open workspaces.

| Scope | Request | Result |
| --- | --- | --- |
| `traces:write` | `POST /v1/traces` | [OTLP/HTTP JSON](https://opentelemetry.io/docs/specs/otlp/) with hex IDs, resource and scope spans, and [GenAI attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/). Success returns `{}`. |
| `traces:write` | `POST /api/v1/traces` | A JSON span or a trace with a `spans` array. Use stable `traceId`, `spanId`, optional `parentSpanId`, `startMs`, `endMs`, `input`, `output` and `attributes`. |
| `read` | `GET /api/v1/traces` and `GET /api/v1/traces/:traceId` | External and experiment traces. A user session only sees its own records. Administrators can inspect all traces. Private runtime access is audited. |
| `experiments:write` | `POST /api/v1/experiments` | Upload results. Only administrator sessions can start trials or run gates. |
| `read` | `GET /api/v1/datasets` and `GET /api/v1/experiments` | Query datasets, comparisons and gate summaries. Runtime workspaces and review decisions remain private. |

Use `q`, `source`, `status`, `model`, `version`, `environment`, `sessionId`, `experimentId`, `minMs`, `maxMs`, `minScore`, `maxScore` and `bloat=true` to narrow results. Score bounds apply to the minimum numeric score of each trace. The list includes facets and a total. Use `limit` (1–200) and `offset` for paging.

Send uncompressed JSON up to 4 MiB and 2,048 spans per request. A child can arrive first. Retry with the same identity and IDs to replace a span without double counting. Payloads above 16 KiB receive a size warning. At 32 KiB the server clips the redacted content and marks the span. See [retention and configuration](env-and-config.md).

## From a trace to a release

The [evaluation API](evaluation-api.md) connects dataset snapshots, repeat trials, blind review, judge calibration and rollout. A reviewer session can open and submit its own blind queue. An administrator can manage all six views. Ordinary accounts can work with their own sessions and traces.

## Session API

All data routes require a Bearer token, and the server derives the owner from that token. Unknown or foreign sessions return `404`, and administrator-only routes return `403` to ordinary users.

| Route | Contract |
| --- | --- |
| `POST /auth/login` | Demo username/password → token and viewer |
| `GET /auth/me` | Authenticated viewer |
| `POST /auth/logout` | Revoke the current token |
| `POST /sessions` | Create an owner session |
| `GET /sessions` | Owner sessions. Use `q`, `limit` and `offset` for search and paging. |
| `POST /messages` | Idempotent task submission |
| `GET /state?threadId=` | Execution attempts and task states |
| `GET /events?threadId=` | Numbered SSE state updates |
| `POST /tasks/revise` | Waiting task, 1–2000 character note |
| `POST /tasks/confirm` | Continue a waiting workflow |
| `POST /tasks/cancel` | Stop further workflow dispatch |
| `PUT /workspace/files?path=` | Create an immutable upload |
| `GET /workspace` | Authorized file entries and SHA-256 |
| `GET /workspace/read?path=` | Authorized text and SHA-256 |
| `POST /tasks/feedback` | Update rating, deduplicate failure cluster |
| `GET /admin/queue` | Administrative triage archive. Use [the review queue](evaluation-api.md#review-and-calibrate) for blind decisions. |
| `GET /admin/triage/summary` | Tier 1 `knownL1Errors`, queue breakdown, and live theoretical saturation progress; administrator only |
| `POST /admin/triage/sample-green` | Deterministically sample clean green completions (`weekly_green_audit`); administrator only |
| `POST /admin/annotations` | Save note, saturation audit flags, and executable assertion |
| `POST /admin/cases/verify-tdd` | Verify Red→Green L1 regression assertion and persist `tdd_status`; administrator only |
| `GET /admin/dataset` | Reviewed regression and calibration cases |
| `POST /admin/dataset/export` | Download the full review archive or a [versioned export](platform-console-api.md#reviewed-datasets) for regression, calibration review or optimization |
| `GET /admin/rollout` | Current rollout policy, verified versions, guardrail status and cohort counts; administrator only |
| `POST /admin/rollout` | Maintain bindings and thresholds while off. Use the versioned release API for advancement. |
| `POST /admin/rollout/rollback` | Immediate in-memory halt that bumps `rollback_epoch` and blocks the canary hash; administrator only |
| `GET /admin/ab-metrics` | Cohort A/B evidence and guardrails, or reason codes when unavailable; administrator only |
| `POST /admin/ab-metrics/simulate` | Fixture-only A/B analysis (`canPromote:false`); administrator only |
| `POST /admin/eval-trials` | Provision a fresh trial account and workspace; administrator only |
| `DELETE /admin/eval-trials/:username` | Remove an idle trial account and workspace; administrator only |

## Workflows and artifacts

Mounted Agent Packs declare workflows with `1..10` steps and optional `confirm: true` review gates.

- The built-in `doc-architect` pack uses two steps. Outline generation ends in waiting, a revision repeats the current step (at most ten times per task), and confirmation advances to final generation.
- Single-step direct-delivery packs (`confirm: false`) complete in one step without pausing.
- Every completed task must produce a real create-only artifact.

## Rollout policy and canary halts

When a rollout policy is active, `POST /sessions` resolves a sticky `agent_variant`/`agent_hash` from a SHA-256 bucket. `GET /sessions` returns that assignment together with `experimentId` and `isWhitelist`. Whitelisted owners always receive the canary version and stay excluded from A/B cohorts.

A halted canary hash rejects new turns with `409 {error:"CANARY_ROLLED_BACK",stableVersion}`. The server checks its cached halt state before dispatch. The [release API](evaluation-api.md#control-a-release) covers configuration, guardrails, rollback and recovery.

## Replay catalogue

Set the optional `scenario` field in a pack’s `catalogue.json` to a JSON file within the pack. `GET /demo-scenario` returns its request, revision and attachments. Without a scenario the editor starts empty. The sample regression action appears only when the scenario provides a `regressionExample`. Unsupported semantic requests fail and are never presented as a model answer.

## Browser views and controls

See [console controls](console-controls.md) for all six views, language selection, keyboard shortcuts and evidence boundaries. The [administrative API](platform-console-api.md) also supports historical exports, evaluation jobs and outbox state. An evaluation-only variant override requires a trusted catalogue version and an ephemeral trial account.
