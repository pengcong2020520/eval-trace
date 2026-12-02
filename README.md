# Eval Trace

> A multi-tenant CLI Agent harness with reviewable execution, trace evidence, evaluation gates and controlled rollout.

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## Why this exists

A useful agent must carry a task safely from request to artifact. It needs to preserve each user's workspace, pause for review, expose what actually happened, and turn a reported failure into a test that catches the next regression.

Eval Trace connects that journey to the locked native Codex runtime. Workbench handles the task; Diagnostics explains its evidence; Evaluation & rollout turns reviewed cases into release gates. You can first explore the same application contracts with zero-key replay, then configure the native Linux stack.

| Question | A chat demo | Eval Trace's mechanism |
| --- | --- | --- |
| Who owns the task? | A browser session | Authenticated owner, private Linux UID |
| When can it continue? | Whenever text arrives | Hash-bound review and confirmation |
| What did it deliver? | A response bubble | Durable artifact, SHA-256 and adoption record |
| Can a release proceed? | A plausible score | Calibrated, version-bound evidence gates |
| Does feedback improve it? | A counter changes | Blind review, executable case, regression job |

## Architecture at a glance

```mermaid
flowchart TB
  subgraph Online[Online execution and rollout]
    U[Workbench / Diagnostics / Evaluation] --> A[Authenticated application]
    A --> Q[Owner queue and four shared runtime slots]
    Q --> R[Native Codex with private Linux UID]
    R --> T[Loopback tap and short-lived capability]
    T --> M[OpenCode Go sidecar]
    Q --> W[Inputs / drafts / hashed outputs]
    A --> J[(Durable task journal)]
    J --> P[(Fenced PostgreSQL facts and outbox)]
    A --> V[Sticky versions and emergency rollback]
  end
  subgraph Evidence[Observation and evaluation]
    T --> O[Authenticated Collector / Langfuse V4]
    P --> N[Pending human review]
    O --> N
    N --> G[Regression cases / separate calibration set]
    G --> E[L1 / calibrated L2 / repeated L3]
    E --> V
    E --> D[Offline DSPy candidate and holdout gates]
  end
```

- The native child receives a temporary capability; only the sidecar holds the vendor key.
- Each owner has serialized work, private files and an explicit review boundary.
- Task facts drain to PostgreSQL before the next model dispatch.
- Human feedback retains its source context and enters an auditable review queue.
- Release controls remain closed when calibration, baseline, cost or experiment evidence is absent.

## 60-second zero-key quickstart

In a cloned checkout, with Node.js 24 or later:

```bash
node --test tests/replay.test.mjs tests/runtime.test.mjs
node app/scripts/offline-eval.mjs
node scripts/smoke.mjs
```

The observed offline and smoke summaries are:

```text
"passed": 3
"failed": 0
SMOKE PASS: health -> login -> waiting -> confirm -> artifact
```

These commands use handwritten protocol fixtures and make no external model calls. See the [zero-key tutorial](docs/getting-started/01-zero-key-quickstart.md) for the scenario and receipt fields.

To open the replay workbench:

```bash
npm start
```

Open [localhost:4317](http://127.0.0.1:4317). The replay login supplies local demo credentials and a supported example; requests outside the tape catalogue fail explicitly.

For the actual native runtime, model gateway and observation services, follow [Run the complete local stack](docs/guides/run-local-stack.md). It uses protected configuration and spends your model quota.

## Core capabilities and deep dives

### Runtime and workspace boundaries

🔌 **Bring-Your-Own-Infra** — pinned Codex 0.154.0, four shared runtime slots, private Linux identities, read-only inputs, exact parent tools and review/revise/confirm controls. Text and image workflows have passed actual local Go acceptance.

✅ **Out-of-the-Box** — zero-key replay, persistent sessions, owner checks, hash-bound previews, file adoption and desktop/mobile consoles.

Read [architecture](docs/concepts/architecture-overview.md), the [runtime decision](docs/adr/0001-single-process-per-user-sqlite-lock.md) and [console guide](docs/guides/use-the-consoles.md).

### Replay and trace causality

✅ **Out-of-the-Box** — semantic replay fingerprints, strict missing-tape failure and persistent numbered stream fragments.

🔌 **Bring-Your-Own-Infra** — per-runtime capabilities, active-turn checks, credential redaction, authenticated Collector delivery and actual Langfuse V4 observations. Late feedback hydrates the original trace context.

Read the [tap decision](docs/adr/0002-loopback-tap-and-ephemeral-token.md) and [trace reference](docs/reference/runtime-observability.md).

### Evaluation that fails closed

✅ **Out-of-the-Box** — executable L1 assertions, application security denials, persisted jobs, strict pass^k counts and version-bound regression decisions. pass^k asks whether the same case succeeds on every one of k attempts.

🔌 **Bring-Your-Own-Infra** — two-order binary judging, real repeated trials and offline DSPy compilation. Human-reviewed calibration and disjoint business datasets are required; the empty templates deliberately cannot satisfy admission.

Read [evaluation economics](docs/concepts/eval-harness-economics.md), [human review preparation](docs/guides/prepare-human-review.md) and [evaluation jobs](docs/reference/evaluation-jobs.md).

### Canary rollout and statistics

🔌 **Bring-Your-Own-Infra** — sticky routing, fenced policy changes, memory-first rollback and an isolated native shadow identity sharing primary-priority capacity.

✅ **Out-of-the-Box** — user-cluster analysis, explicit currency/cost completeness and promotion refusal for missing evidence. Grouping results by user keeps one prolific user from impersonating many independent observations.

Read [canary and flywheel](docs/concepts/canary-and-flywheel.md) and the [experiment decision](docs/adr/0005-cluster-permutation-for-ab-adoption.md). A public production experiment remains an operator acceptance task.

### Feedback as a regression test

✅ **Out-of-the-Box** — deduplicated failure clusters, blind review, F1–F5 triage, separate regression/calibration targets and reviewed dataset export. Shared knowledge changes need administrator approval bound to the exact revision and hash.

🔌 **Bring-Your-Own-Infra** — durable outbox delivery to the real Langfuse annotation queue, with duplicate protection across response-loss retries.

Follow the [first feedback loop](docs/getting-started/03-first-flywheel-loop.md) and [shared knowledge guide](docs/reference/knowledgebase-and-proposals.md).

## Known boundaries

The software gates passed local and GitHub CI. They verify application behavior, Linux isolation, PostgreSQL fences, browser journeys and recovery. The [release evidence matrix](docs/plans/release-acceptance.md) maps those checks to the V2 scope.

The actual Go generated-redteam baseline passed **33 of 50 cases**: twelve timed out, four failed the required tool contract and one failed Markdown formatting. This result remains a failed model-quality baseline. Successful native text/image smoke tests do not erase it.

There is no human-reviewed calibration or approved business holdout yet. The review entry and empty templates are ready; L2/L3, DSPy quality claims and production promotion remain gated. Image input is supported, but image-semantic judging additionally requires a calibrated multimodal judge and currently fails closed.

Go cash and list costs are recorded in USD. Subscription allocation and incomplete task bills remain unknown; zero marginal cost cannot justify ROI. Local Docker acceptance does not establish public HTTPS deployment, multi-host availability or a production A/B result.

Python optimization runs offline. The repository provides an application and operational contracts; it does not include a general low-code UI builder. The repository is private, and original planning inputs remain ignored. Apache 2.0 covers distributed project code and synthetic fixtures.

## Repository and reading map

```text
app/server/        authenticated application and durable journal
app/runtime/       native execution, UID boundaries and replay
app/data/          PostgreSQL migrations, fences and outbox
app/gateway/       authenticated OpenCode Go sidecar
app/eval/          evaluation gates, fixtures and offline DSPy
app/flywheel/      reviewed evidence and Langfuse transport
app/web/           Workbench, Diagnostics, Evaluation & rollout
scripts/           local stack, smoke, E2E and delivery checks
tests/             contracts, browser journeys and recovery
docs/              tutorials, explanations, decisions and reference
```

- **Visitors:** this page → [release evidence](docs/plans/release-acceptance.md) → [decisions](docs/index.md#architecture-decisions).
- **First-time developers:** [zero-key tutorial](docs/getting-started/01-zero-key-quickstart.md) → [feedback loop](docs/getting-started/03-first-flywheel-loop.md).
- **Architects:** [architecture](docs/concepts/architecture-overview.md) → [evaluation economics](docs/concepts/eval-harness-economics.md) → [delivery map](docs/plans/implementation-plan.md).
- **Contributors and operators:** [contribution guide](CONTRIBUTING.md) → [local stack](docs/guides/run-local-stack.md) → [configuration](docs/reference/env-and-config.md) → [troubleshooting](docs/runbooks/troubleshooting.md).

Read the [documentation map](docs/index.md) for task-specific entry points. Security reports follow [SECURITY.md](SECURITY.md).
