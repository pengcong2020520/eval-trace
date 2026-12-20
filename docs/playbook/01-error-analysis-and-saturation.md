# 1. Error analysis and theoretical saturation

Goal: spend human review on unknown behavior, build an open failure taxonomy, and stop only when new reviews stop changing it. Implementation: `app/server/triage.mjs`.

## Run a three-tier pre-triage funnel

| Tier | Input | Action |
| --- | --- | --- |
| 1. Known deterministic failure | L1, provider, protocol, artifact, timeout, and engineering error codes | Increment `knownL1Errors`; do not auto-enqueue human triage |
| 2. Implicit anomaly cluster | Negative feedback and behavioral signals | Merge reasons into one `(owner, session, task, step)` queue row |
| 3. Green baseline audit | Completed, zero-error, unqueued tasks | Sample independently of complaints to counter selection bias |

Unclassified failures go to Tier 2 with the originating trace. The [triage settings](../reference/env-and-config.md) control the revision and edit thresholds. Custom revision thresholds emit `high_revision_count`. By default Tier 2 detects `revise_gte_2`, `user_cancelled`, `length_truncated`, `context_bloat` above 16,384 bytes, and `high_edit_distance` at `0.30` or more. Explicit negative feedback joins the same cluster. `GET /admin/queue?sort=priority` ranks unlabelled items by signal weight, multiple signals, novelty, and available uncertainty; it does not invent model confidence.

As an administrator, inspect `GET /admin/triage/summary` for engineering counters, queue buckets, saturation, and TDD status. For Tier 3, call `POST /admin/triage/sample-green` with `{count:5,seed:"weekly-2026-01"}`. Count must be 1–20. Seeded SHA-256 ordering makes the sample reproducible and repeated identical requests idempotent.

To try automatic sampling locally, run `EVAL_POSITIVE_SAMPLE_RATE=1 npm start` and complete a clean task. Open Diagnostics as admin. Check the pending sample and its stratum, then review the actual output. Sampling never assigns a verdict. The sampler uses a stable hash per task within each combination of variant, attachment presence and revision history. The rate is a probability, so small strata can yield zero samples.

Failed attempts, trial accounts, negative feedback and earlier queue entries disqualify a task. Later negative feedback or substantial editing moves a sampled item to the anomaly bucket while preserving its sampling receipt. Manual and automatic audits share the same eligibility checks.

## Code openly before forcing a taxonomy

1. Start in **blind** review. Read the input, output, trace, and tools; return a fresh Pass/Fail and write an open note before seeing failure categories.
2. Record the **first failure**, not every downstream symptom. Provide one reasonable corrected output, not an exact-match target.
3. Move to **convergent** review and select one primary code for a failure:

| Code | First-failure definition |
| --- | --- |
| F1 | Missing or polluted context / structural completeness gap |
| F2 | Tool or mandatory skill contract failure (including ungrounded/fabricated tool or URL refs) |
| F3 | Static rule, policy, or confirmation boundary violation |
| F4 | Cross-turn state or revision loss |
| F5 | Reasoning failure despite complete inputs |

These labels organize review; they do not replace the open note. Add secondary tags only after the primary cause is clear. If evidence suggests a new category, set `addedNewCategory:true`. If it changes an existing definition, set `modifiedCategoryBoundary:true`. Both are persisted in `saturation_log` for convergent reviews.

## Stop on evidence, not a fixed review quota

The default rule requires both:

- at least **30 convergent reviews** (`minBase=30`), and
- a trailing run of **18 consecutive reviews** with neither a new category nor a changed boundary (`windowSize=18`).

Any taxonomy mutation resets the trailing streak to zero. Blind reviews do not advance it. `checkTheoreticalSaturation()` implements exactly this `baseMet && windowMet` rule; the summary endpoint accepts positive integer `minBase` and `windowSize` overrides.

Saturation means this taxonomy stopped changing under the current sample and review protocol. It does not prove product quality, complete failure discovery, or judge accuracy. Resume open coding when the task mix, Agent Pack, model revision, or failure mechanism changes.

## Close the loop

Save deterministic failures as L1 regression cases and semantic binary decisions as separate calibration cases. Verify the former Red→Green in [chapter 3](03-l1-code-gates-tdd-and-mutation-meta-eval.md); calibrate the latter in [chapter 4](04-l2-binary-judge-and-rogan-gladen-calibration.md). Replay queue entries remain protocol fixtures, not live user evidence.
