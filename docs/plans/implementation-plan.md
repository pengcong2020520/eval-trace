# From the local MVP to the V2 harness

This page is for the project owner coordinating delivery. It records the sequence from the first working loop to the integrated platform, and the evidence still needed for a measured production release.

## The starting point

[PR 1](https://github.com/pengcong2020520/eval-trace/pull/1) shipped a working local application. Its review/revise/confirm/artifact/feedback/annotation path passes actual HTTP and desktop/mobile tests. An added assertion rejects a deliberately damaged output. The [acceptance record](01-mvp-acceptance.md) separates that evidence from model and infrastructure claims.

The V2 source archive was read in full across five volumes, all reference modules and supplied tests. The current upstream baseline was also inspected. It already has migration 025 and broader multi-agent pool behavior; blindly copying the archive would overwrite a migration or weaken supported behavior. This repository implements explicit standalone boundaries rather than importing the upstream tutorial and design studio.

## Delivery sequence

The MVP merged first. Runtime, evaluation and data/rollout then developed in isolated worktrees and merged sequentially after combined regression. Integration added actual service transport and the three consoles.

| PR | Delivered result | Current state |
| --- | --- | --- |
| [1](https://github.com/pengcong2020520/eval-trace/pull/1) | Zero-key workflow, review, artifact and feedback loop | Merged |
| [2](https://github.com/pengcong2020520/eval-trace/pull/2) | Source review, requirement map and delivery gates | Merged |
| [3](https://github.com/pengcong2020520/eval-trace/pull/3) | PostgreSQL fences, outbox, routing and clustered decisions | Merged |
| [4](https://github.com/pengcong2020520/eval-trace/pull/4) | Pinned native Codex, capability Tap and observability | Merged |
| [5](https://github.com/pengcong2020520/eval-trace/pull/5) | Authenticated OpenCode Go sidecar and real text smoke | Merged |
| [6](https://github.com/pengcong2020520/eval-trace/pull/6) | Native images, durable streaming and version catalogue | Merged |
| [7](https://github.com/pengcong2020520/eval-trace/pull/7) | Strict evaluation, judge admission and offline DSPy | Merged |
| [8](https://github.com/pengcong2020520/eval-trace/pull/8) | Complete backend integration and local service stack | Merged |
| [9](https://github.com/pengcong2020520/eval-trace/pull/9) | Workbench, Diagnostics, Evaluation & rollout, native login | Merged |
| Release evidence | Current capability map and reproducible delivery record | Final documentation gate |

The sections below retain the work-package contracts used during delivery. The [release acceptance record](release-acceptance.md) maps the current C0–C20 surfaces to their actual evidence. Historical package records retain their original test counts; the release record identifies the combined baseline.

## Runtime and observability PR

Implement native Codex App Server using a separately locked official binary, not the desktop application's CLI. Keep one active runtime and history home per owner. Pass authenticated task identity into the adapter and verify every dynamic tool callback against its connection and active turn.

The runtime receives a short-lived loopback capability; the real gateway key stays in the parent. Bound request size, concurrency, response frames and duration. Revoke the active turn precisely, propagate cancellation and stream with backpressure.

Replace unsafe reference redaction with deep/cyclic-object fail-closed behavior and streaming tests at every secret split position. Export bounded OTLP asynchronously. Save redacted snapshots; only a remote 404 can trigger late hydration.

**Merge evidence:** four-owner causal isolation, stale-turn races, interrupted streams, long-secret split tests, queue overflow, 404/401/503 distinction, native protocol execution, and Linux uid/read-only/network-denial container tests. Real model and remote telemetry acceptance are reported separately.

## Evaluation PR

Validate all statistics and dataset entries before computing a result. A pass^k estimate requires legal counts and independent live trials. Calibrate each rubric against human-reviewed, provenance-bound examples. A two-order judge must agree and quote evidence from the actual output.

Lease fixed evaluation slots; never reset an active trial. Record cost per task with currency and source. Reject missing baseline, NaN, absent cost or unknown provenance in Pareto and regression decisions.

Provide fifty executable application security cases, alongside a distinct opt-in live prompt-injection suite. Keep Python DSPy offline; validate-only cannot emit a compiled skill. Train, validation and holdout sets must be disjoint by ID and content. Export only after a real held-out quality gate.

**Merge evidence:** malformed/empty suite failures, lease exclusion under parallel load, calibration provenance rejection, invalid-number gates, judge-order disagreement, fifty denied application cases, Python dataset validation and missing-live-config exit 1. Fixture math is never presented as measured judge quality.

## Data, rollout and flywheel PR

Provide a self-contained PostgreSQL schema with owner relationships, NOSUPERUSER roles and shard-epoch write guards. Use checksummed, idempotent migrations. Global policy writes and owner-scoped facts have different fences.

Use an outbox with unique step-cluster keys, claims, retry leases and idempotent external delivery. A rating update must not duplicate the queue. Keep hydration and queue acknowledgement accurate during service failures.

Version routing is sticky by user. Recycle only at idle boundaries. Rollback blocks the candidate in memory before waiting on the database. Full promotion recomputes server-side A/B evidence and compares experiment identity, window, hashes and rollback epoch atomically.

Shadow execution uses a dedicated identity, reserved capacity, read-only input snapshots and deny-by-default side-effect tools. Keep shadow usage out of user budgets and A/B cohorts. Report task and user counts separately; the source's 392-task example is not a universal clustered-power guarantee.

**Merge evidence:** actual PostgreSQL migrations and denied writes, stale epoch, cross-owner facts, concurrent outbox workers, external retry, rollback during DB outage, promotion/rollback race, overlapping users, unknown ROI/currency, shadow symlink/unknown-tool denial and real workspace/ledger invariance.

## Platform integration PR

Wire the adapters into explicit replay and production modes. Production startup must fail if its security prerequisites are missing. Keep the replay entry key-free.

Build a bounded Node application image and a self-contained Compose topology. The optional observability profile must include its database, Redis, ClickHouse and object storage dependencies. Validate Collector configuration against the pinned binary. Provide Bifrost and Langfuse configuration without checked-in credentials.

**Merge evidence:** real Docker build/start/health/workflow smoke, container uid boundaries, PostgreSQL integration, Collector config validation, backup/restore smoke and tested distribution artifacts. A container running on this workstation is not a deployed production host.

## Console completion PR

Complete the three reader-facing consoles with real service data. Preserve the existing mobile and safe-text contracts. Cover server-restart recovery, proposals, budgets, signed previews, artifact adoption, reasoning availability, two-stage annotation, evaluation results, Pareto decisions, rollout controls and A/B locks.

**Merge evidence:** browser tests for all supported states, hashes before adoption/export, administrator enforcement, unsafe HTML preview refusal, unavailable-data labels, disabled promotion when evidence is insufficient, mobile layout and reload persistence.

## Requirements from C0 to C20

All twenty-one component responsibilities now have a backend or console surface. Their evidence differs: deterministic application tests, actual local infrastructure, live model trials and human-reviewed statistical acceptance must remain distinguishable. See the [C0–C20 evidence matrix](release-acceptance.md#component-evidence-matrix) for each boundary.

The local deployment implements a single-host journal and fenced data service. It does not implement or certify the source archive's etcd replica promotion and tail-repair topology. The diagnostic console exposes recorded timing and child details; a graphic timeline is a remaining presentation enhancement.

## Merge and branch lifecycle

Each implementation PR includes a local evidence record, runs `npm run verify`, and adds relevant real integration tests. GitHub core, browser, docs and delivery checks must pass on the exact head commit. A changed head invalidates the previous merge decision.

After merging, fetch main, run its combined regression and wait for main's CI/CD artifact checks. Only then clear the worktree and delete the merged local and remote branch. Active branches belong to named work packages; abandoned branches are explicitly closed and removed.

GitHub's current account plan does not enable branch protection for this private repository. The repository stays private, automatic merged-branch deletion is enabled, and the delivery process checks statuses before every merge.

## Documentation and acceptance boundaries

Public documentation follows the supplied reader map: tutorials teach one reproducible task, concepts explain one decision, guides solve one operation, reference pages enumerate actual contracts, and five ADRs explain rejected alternatives. English README is the source of truth; the Chinese mirror is checked against its source hash. Internal links, file paths, environment and CLI drift, private-path leakage and Quickstart execution are CI gates.

All original inputs and project documents stay inside the project directory. The source inputs are ignored; maintained human-readable docs live in `docs/`.

Code plus protocol tests, real local infrastructure tests, and live model/production receipts are different evidence levels. The configured Go text/image workflow and Langfuse V4 transport have real local receipts. The fifty-case generated-redteam baseline passed 33 cases and failed 17; it remains a failed live gate.

The owner confirmed that no human calibration data exists and elected to finish code and the pending-review entry. The [review preparation guide](../guides/prepare-human-review.md), empty templates, administrator annotation and dataset export are available. Human L2 calibration, reviewed L3 business baselines, multimodal judge calibration, DSPy holdout quality and production A/B remain pending. No labels, baseline scores or ROI are invented to close those gates.
