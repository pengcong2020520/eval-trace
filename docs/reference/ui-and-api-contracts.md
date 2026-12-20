# Local UI and HTTP contracts

All data routes require a Bearer token. The server derives the owner from that token. Unknown or foreign sessions return 404; administrator-only routes return 403 to ordinary users.

| Route | Contract |
| --- | --- |
| `POST /auth/login` | Demo username/password → token and viewer |
| `GET /auth/me` | Authenticated viewer |
| `POST /auth/logout` | Revoke the current token |
| `POST /sessions` | Create an owner session |
| `GET /sessions` | List the owner's sessions |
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
| `GET /admin/queue` | Reviewer queue (`?sort=priority` ranks unlabelled items first) |
| `GET /admin/triage/summary` | Tier 1 `knownL1Errors`, queue breakdown, and live theoretical saturation progress; administrator only |
| `POST /admin/triage/sample-green` | Deterministically sample clean green completions (`weekly_green_audit`); administrator only |
| `POST /admin/annotations` | Save note, saturation audit flags, and executable assertion |
| `POST /admin/cases/verify-tdd` | Verify Red→Green L1 regression assertion and persist `tdd_status`; administrator only |
| `GET /admin/dataset` | Reviewed regression and calibration cases |
| `POST /admin/dataset/export` | Download the full review archive or a [versioned export](platform-console-api.md#reviewed-datasets) for regression, calibration review or optimization |
| `GET /admin/rollout` | Current rollout policy, verified versions, guardrail status and cohort counts; administrator only |
| `POST /admin/rollout` | Configure Canary/Shadow/A-B stage and thresholds; administrator only |
| `POST /admin/rollout/rollback` | Immediate in-memory halt that bumps `rollback_epoch` and blocks the canary hash; administrator only |
| `GET /admin/ab-metrics` | Cohort A/B evidence and guardrails, or reason codes when unavailable; administrator only |
| `POST /admin/ab-metrics/simulate` | Fixture-only A/B analysis (`canPromote:false`); administrator only |
| `POST /admin/eval-trials` | Provision a fresh trial account and workspace; administrator only |
| `DELETE /admin/eval-trials/:username` | Remove an idle trial account and workspace; administrator only |

Workflows are declared by the mounted Agent Pack (`1..10` steps, optional `confirm: true` review gates). The built-in `doc-architect` pack uses two steps: outline generation ends in waiting, a revision repeats the current step (at most ten times per task), and confirmation advances to final generation. Single-step direct-delivery packs (`confirm: false`) complete in one step without pausing. A completed task must have a real create-only artifact.

When a rollout policy is active, `POST /sessions` resolves a sticky `agent_variant`/`agent_hash` from a SHA-256 bucket and `GET /sessions` reports it with `experimentId` and `isWhitelist`. Whitelisted owners always receive the canary version and are excluded from A/B cohorts. A halted canary hash rejects new turns with `409 {error:"CANARY_ROLLED_BACK",stableVersion}`; the halt is served from memory so it takes effect in under one millisecond. The [console API reference](platform-console-api.md) documents policy configuration, guardrail-driven rollback, cohort evidence and the fixture-only simulation endpoint.

The replay catalogue is exposed by `GET /demo-scenario`. It contains the supplied request and revision. Unsupported semantic requests fail; they are never presented as a model answer.

The three browser views are Workbench, Diagnostics and Evaluation (`工作台`, `诊断与标注`, `评测与灰度` when toggled via the topbar `中文 / EN` switch persisted in `localStorage` under `eval_trace_lang`, defaulting to English). When `/health` reports Replay demo mode, the topbar exposes a 1-click `alice ⇄ admin` perspective switcher backed by `POST /auth/login`. Diagnostics displays waterfall context-bloat (`>16 KiB`) and truncation indicators, theoretical saturation progress with 3-tier pre-triage counts (`GET /admin/triage/summary`, `POST /admin/triage/sample-green`), and 1-click Red→Green TDD verification (`POST /admin/cases/verify-tdd`). Evaluation displays Pareto provenance (`live-model` vs `fixture-demo`), rollout policy controls with `<1ms` emergency rollback, and fixture-only A/B cohort simulation (`canPromote: false`). Admin evaluation routes are `GET/POST /admin/evals` and `GET /admin/flywheel`; the [console API reference](platform-console-api.md) details their evidence fields. An evaluation-only variant override must match a trusted catalogue version and come from an ephemeral trial account.
