# 1. Error analysis and theoretical saturation

Goal: spend human review on unknown behavior, build an open failure taxonomy, and stop only when new reviews stop changing it. Implementation: `app/server/triage.mjs`.

## Run a three-tier pre-triage funnel

| Tier | Input | Action |
| --- | --- | --- |
| 1. Known deterministic failure | L1, provider, protocol, artifact, timeout, and engineering error codes | Increment `knownL1Errors`; do not auto-enqueue human triage |
| 2. Implicit anomaly cluster | Negative feedback and behavioral signals | Merge reasons into one `(owner, session, task, step)` queue row |
| 3. Green baseline audit | Completed, zero-error, unqueued tasks | Sample independently of complaints to counter selection bias |

Tier 2 detects `revise_gte_2`, `user_cancelled`, `length_truncated`, `context_bloat` above 16,384 bytes, and `high_edit_distance` at `0.30` or more. Explicit negative feedback joins the same cluster. `GET /admin/queue?sort=priority` ranks unlabelled items by signal weight, multiple signals, novelty, and available uncertainty; it does not invent model confidence.

As an administrator, inspect `GET /admin/triage/summary` for engineering counters, queue buckets, saturation, and TDD status. For Tier 3, call `POST /admin/triage/sample-green` with `{count:5,seed:"weekly-2026-01"}`. Count must be 1–20. Seeded SHA-256 ordering makes the sample reproducible and repeated identical requests idempotent.

## Code openly before forcing a taxonomy

1. Start in **blind** review. Read the input, output, trace, and tools; return a fresh Pass/Fail and write an open note before seeing failure categories.
2. Record the **first failure**, not every downstream symptom. Provide one reasonable corrected output, not an exact-match target.
3. Move to **convergent** review and select one primary code for a failure:

| Code | First-failure question |
| --- | --- |
| F1 | Did the agent misunderstand or omit a requirement? |
| F2 | Was necessary role, reference, or retrieved context missing or wrong? |
| F3 | Did the output violate its format, structure, grounding, or redline contract? |
| F4 | Did a revision lose a previously established fact or constraint? |
| F5 | Did tool selection, execution, or side-effect handling cause the failure? |

These labels organize review; they do not replace the open note. Add secondary tags only after the primary cause is clear. If evidence suggests a new category, set `addedNewCategory:true`. If it changes an existing definition, set `modifiedCategoryBoundary:true`. Both are persisted in `saturation_log` for convergent reviews.

## Stop on evidence, not a fixed review quota

The default rule requires both:

- at least **30 convergent reviews** (`minBase=30`), and
- a trailing run of **18 consecutive reviews** with neither a new category nor a changed boundary (`windowSize=18`).

Any taxonomy mutation resets the trailing streak to zero. Blind reviews do not advance it. `checkTheoreticalSaturation()` implements exactly this `baseMet && windowMet` rule; the summary endpoint accepts positive integer `minBase` and `windowSize` overrides.

Saturation means this taxonomy stopped changing under the current sample and review protocol. It does not prove product quality, complete failure discovery, or judge accuracy. Resume open coding when the task mix, Agent Pack, model revision, or failure mechanism changes.

## Close the loop

Save deterministic failures as L1 regression cases and semantic binary decisions as separate calibration cases. Verify the former Red→Green in [chapter 3](03-l1-code-gates-tdd-and-mutation-meta-eval.md); calibrate the latter in [chapter 4](04-l2-binary-judge-and-rogan-gladen-calibration.md). Replay queue entries remain protocol fixtures, not live user evidence.
