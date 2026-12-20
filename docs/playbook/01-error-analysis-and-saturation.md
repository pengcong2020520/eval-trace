# 1. Error analysis and theoretical saturation

Focus human review on unknown agent failures, classify them into an open taxonomy, and stop reviewing when new cases stop changing the categories. Running this chapter produces a prioritized queue in Diagnostics, primary F1–F5 labels backed by open notes, and a saturation receipt from `GET /admin/triage/summary`.

Triage logic lives in `app/server/triage.mjs`.

## Filter noise with a three-tier pre-triage funnel

| Tier | Input | Action |
| --- | --- | --- |
| 1. Known deterministic failure | L1, provider, protocol, artifact, timeout, and engineering error codes | Increment `knownL1Errors` and skip automatic human triage |
| 2. Implicit anomaly cluster | Negative feedback and behavioral signals | Merge reasons into one `(owner, session, task, step)` queue row |
| 3. Green baseline audit | Completed, zero-error, unqueued tasks | Sample independently of complaints to counter selection bias |

Unclassified failures enter Tier 2 together with their originating trace. Explicit negative feedback joins the same cluster. Default Tier 2 signals detect `revise_gte_2`, `user_cancelled`, `length_truncated`, `context_bloat` above 16,384 bytes, and `high_edit_distance` at `0.30` or more. Custom revision thresholds emit `high_revision_count`. Configure revision and edit thresholds in [triage settings](../reference/env-and-config.md).

Inspect the prioritized queue and counters as an administrator.

- Call `GET /admin/queue?sort=priority` to rank unlabelled items by signal weight, multiple signals, novelty, and available uncertainty. This endpoint does not invent model confidence.
- Call `GET /admin/triage/summary` to inspect engineering counters, queue buckets, saturation status, and TDD status.

## Sample clean tasks for a green baseline

Call `POST /admin/triage/sample-green` with `{count:5,seed:"weekly-2026-01"}` to pull a reproducible Tier 3 audit batch. `count` accepts integers from 1 to 20. Seeded SHA-256 ordering keeps the sample reproducible and makes repeated identical requests idempotent.

To try automatic sampling locally, run `EVAL_POSITIVE_SAMPLE_RATE=1 npm start`, complete a clean task, and open **Diagnostics** as admin. Check the pending sample and its stratum, then review the actual output.

- Sampling never assigns a verdict.
- The sampler uses a stable hash per task within each combination of variant, attachment presence, and revision history.
- Because the rate is a probability, small strata can yield zero samples.
- Failed attempts, trial accounts, negative feedback, and earlier queue entries disqualify a task.
- Later negative feedback or substantial editing moves a sampled item into the anomaly bucket while preserving its sampling receipt.
- Manual and automatic audits share the same eligibility checks.

## Code failures openly before assigning categories

1. Start in **blind** review. Read the input, output, trace, and tools. Record a fresh Pass or Fail and write an open note before viewing failure categories.
2. Capture only the **first failure** and leave downstream symptoms out of the primary diagnosis. Write one reasonable corrected output. Exact-match grading is unnecessary here.
3. Switch to **convergent** review and assign one primary code.

| Code | First-failure definition |
| --- | --- |
| F1 | Missing or polluted context / structural completeness gap |
| F2 | Tool or mandatory skill contract failure (including ungrounded/fabricated tool or URL refs) |
| F3 | Static rule, policy, or confirmation boundary violation |
| F4 | Cross-turn state or revision loss |
| F5 | Reasoning failure despite complete inputs |

Keep the open note alongside the label because codes organize review without replacing qualitative evidence. Add secondary tags only after the primary cause is clear.

When a case requires changing the taxonomy, record the mutation flags in `saturation_log` during convergent review.

- Set `addedNewCategory:true` when evidence reveals a new category.
- Set `modifiedCategoryBoundary:true` when evidence changes an existing category definition.

## Stop reviewing on theoretical saturation

By default, saturation requires both conditions to pass in `checkTheoreticalSaturation()`, which evaluates `baseMet && windowMet`.

- At least **30 convergent reviews** (`minBase=30`).
- A trailing streak of **18 consecutive convergent reviews** with zero new categories and zero boundary changes (`windowSize=18`).

Any taxonomy mutation resets the trailing streak to zero. Blind reviews never advance the streak. Override thresholds when querying `GET /admin/triage/summary` by passing positive integer `minBase` and `windowSize` parameters.

> [!NOTE]
> Saturation confirms only that the taxonomy stopped changing under the current sample and review protocol. It does not prove product quality, complete failure discovery, or judge accuracy. Replay queue entries also stay protocol fixtures and never count as live user evidence.

Resume open coding whenever the task mix, Agent Pack, model revision, or failure mechanism changes.

## Route classified failures to executable checks

- Save deterministic failures as L1 regression cases and verify them Red→Green in [chapter 3](03-l1-code-gates-tdd-and-mutation-meta-eval.md).
- Save semantic binary decisions as separate calibration cases and measure them in [chapter 4](04-l2-binary-judge-and-rogan-gladen-calibration.md).
