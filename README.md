# Eval Trace

> A cloud-agent harness that turns reviewable task execution into executable regression tests.

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## Why this exists

A useful agent does more than return plausible text. It must preserve each user's workspace, stop at a human review boundary, produce verifiable files, and turn a reported failure into a test that catches the next regression.

Eval Trace starts with that whole journey. The included example uses deterministic protocol replay, so you can inspect every boundary without registering for a model service. The production adapters grow from the same contracts; their external acceptance remains explicit.

| Question | A chat demo | Eval Trace's local contract |
| --- | --- | --- |
| Who owns this task? | A browser session | Authenticated owner, durable session |
| When can it continue? | Whenever text arrives | Checks pass, then a person confirms |
| What was delivered? | A response bubble | A create-only file and SHA-256 |
| Does feedback matter? | A counter changes | A deduplicated annotation case |
| Will the failure return? | Ask again and hope | An executable red/green regression |

## Architecture at a glance

```mermaid
flowchart TB
  U[User workbench] --> A[Authenticated HTTP application]
  A --> Q[Per-owner task queue]
  Q --> R[Runtime provider]
  R --> T[Loopback replay tap]
  T --> F[Checked-in SSE protocol fixtures]
  Q --> W[Inputs / drafts / create-only outputs]
  A --> S[(SQLite task and feedback store)]
  S --> N[Reviewer annotation queue]
  N --> G[Executable regression dataset]
  G --> C[Offline CI gate]
```

- Task identity comes from the server's authenticated context.
- The outline ends at a review boundary; human waiting time is separate from execution.
- A confirmed task creates an output artifact in the owner's workspace.
- Negative feedback creates one queue item for a workflow-step cluster.
- The reviewer adds a check that accepts the current output and rejects a damaged one.

## 60-second zero-key quickstart

In a cloned checkout, with Node.js 24 or later:

```bash
node --test tests/replay.test.mjs tests/runtime.test.mjs
node app/scripts/offline-eval.mjs
node scripts/smoke.mjs
```

The commands make no external model calls. The offline report identifies its source as handwritten protocol fixtures. See the [zero-key tutorial](docs/getting-started/01-zero-key-quickstart.md) for the exact scenario and report fields.

To open the workbench:

```bash
npm start
```

Open [localhost:4317](http://127.0.0.1:4317). Use the supplied local demo account and the prefilled request. The UI labels replay mode; arbitrary prompts outside the fixture catalogue fail explicitly.

> [!IMPORTANT]
> The included fixtures verify application contracts. They are not recordings of real model answers and do not measure model quality or statistical stability.

## Core capabilities and deep dives

### Runtime and workspace boundaries

✅ **Out-of-the-Box** — persistent sessions, authenticated owner checks, per-owner serialization, review/revise/confirm controls and create-only artifacts.

Read the [architecture explanation](docs/concepts/architecture-overview.md) and [single-runtime decision](docs/adr/0001-single-process-per-user-sqlite-lock.md).

### Replay and trace causality

✅ **Out-of-the-Box** — semantic request fingerprints, strict missing-tape failure and inspectable execution attempts.

Read the [replay decision](docs/adr/0002-loopback-tap-and-ephemeral-token.md). Live model gateways and OTLP storage require infrastructure acceptance.

### Evaluation that fails closed

✅ **Out-of-the-Box** — exact skill and content assertions, HTTP/browser tests and a deliberate contract mutation that must turn the gate red.

Read [evaluation economics](docs/concepts/eval-harness-economics.md). A fixture pass is kept separate from live LLM-judge calibration.

### Canary rollout and statistics

🗺️ **Reference Pattern** — the source plan calls for sticky version routing, memory-first rollback, isolated shadow runs and user-cluster A/B decisions.

The [delivery plan](docs/plans/01-mvp.md) identifies the first implemented slice. Production statistics will use measured experiment data rather than the design mockup's numbers.

### Feedback as a regression test

✅ **Out-of-the-Box** — a negative rating enters the reviewer queue once; an annotation binds a concrete, executable assertion to that failure.

Follow the [first feedback loop](docs/getting-started/03-first-flywheel-loop.md) and inspect the [API contracts](docs/reference/ui-and-api-contracts.md).

## Known boundaries

The local demo binds to loopback and uses demo accounts. Its SQLite storage and ordinary local processes do not constitute a Linux uid sandbox or a three-node PostgreSQL deployment.

The project does not include a low-code UI builder. Python optimization stays offline. A live model, Bifrost, Langfuse and cluster infrastructure must be configured and tested before claiming production acceptance.

The current repository is private. The license covers distributed project code and synthetic fixtures; original planning inputs are kept outside the tracked public documentation.

## Repository and reading map

```text
app/server/       authenticated application and persistent state
app/runtime/      provider and replay protocol
app/eval/         synthetic scenarios and SSE fixtures
app/web/          user and reviewer workbench
scripts/          smoke, E2E, docs and delivery checks
tests/            contract tests and browser journey
docs/             tutorials, explanations, decisions and reference
```

- **Visitors:** this page → [architecture](docs/concepts/architecture-overview.md) → [decisions](docs/index.md#architecture-decisions).
- **First-time developers:** [zero-key tutorial](docs/getting-started/01-zero-key-quickstart.md) → [feedback loop](docs/getting-started/03-first-flywheel-loop.md).
- **Architects:** [evaluation economics](docs/concepts/eval-harness-economics.md) → [source review and MVP boundary](docs/plans/01-mvp.md).
- **Contributors and operators:** [contribution guide](CONTRIBUTING.md) → [configuration](docs/reference/env-and-config.md) → [troubleshooting](docs/runbooks/troubleshooting.md).

Read the [documentation map](docs/index.md) for task-specific entry points. Security reports follow [SECURITY.md](SECURITY.md).
