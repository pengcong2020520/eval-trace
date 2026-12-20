# Integrated console contracts

Status: implemented server contracts. HTTP acceptance covers owner checks, durable state, previews, adoption, annotations, evaluation jobs and flywheel delivery. The console package adds the corresponding views.

## Reader and purpose

This reference is for developers connecting the three consoles. It defines payloads without substituting simulated counters for live results. Unavailable values are null and carry a reason code. Authentication and owner checks apply to every data endpoint; administrative endpoints require the server-resolved administrator.

## Workbench

`GET /workbench` returns viewer, mode, storageMode, agent version/hash, workflow `{id,steps}`, selectedModel, modelSource, runtime `{activeOwners,limit}`, budget `{period,inputTokens,outputTokens,limitTokens,percent,downgraded,exceeded,cashCost,currency}` and capabilities `{proposals,previews,adoption}`. Costs retain their configured currency and source fields.

Existing session, task, event, upload, workspace and feedback endpoints remain compatible. Session search uses `GET /sessions?q=`. Latest task states include queued/running/waiting/completed/needs-review/failed/cancelled/unconfirmed. Controls act only on the current owner's task. Retry is available for failed, needs-review and unconfirmed tasks. Submission retries reuse the original clientMessageId.

`POST /tasks/propose` accepts `{threadId,sourceTaskId,workflow,params,reason}` and returns `{taskId,status:"proposed"}`. A session has at most three pending proposals. `POST /tasks/confirm` authorizes a proposal only within the current user's actual resource permissions; the model cannot approve it. Cancel removes its ability to dispatch.

`POST /previews` accepts `{path}` and returns `{url,sha256,expiresAt}`. A preview capability is short-lived and bound to the owner, path and current content hash. A changed/expired artifact returns 410. Preview content uses a restricted CSP. `POST /tasks/adopt` accepts `{threadId,taskId,path,sha256,editedText?}` and returns `{adopted:true,sha256,editDistance,editDistanceMethod}`. The first adoption binds the receipt to that artifact. Repeats return the same distance with `duplicate:true`. The Workbench lets you edit a copy before adopting. The server stores only the distance and method alongside the artifact identity. Comparisons above 2,000 characters per input or 1,000,000 cells return null for differing texts.

Text uploads use `md`, `txt`, `json` or `csv`, remain at most 256 KiB each and preserve immutable original-byte hashes.

## Diagnostics and annotation

`GET /traces?threadId=` returns `{traces:[{turnId,taskId,stepIndex,traceId,spanId,links,elapsedMs,queueWaitMs,source,snapshot,truncated,reasoningMode}]}`. The owner can inspect only their session. Reasoning modes are raw, summary or unavailable; no summary is labeled raw. Generation and tool children retain payload/fed byte counts and redaction/truncation flags.

The [standalone blind review page](../guides/prepare-human-review.md) at `/review` has its own restricted API. A reviewer can access these four routes and their own login, logout and account. Administrators can use both consoles.

| Method and path | Contract |
| --- | --- |
| `GET /reviews/queue` | Returns opaque queue IDs, personal draft flags and the signed-in user's completed count. The ordering is independent of anomaly priority. |
| `GET /reviews/items/<id>` | Returns redacted input, output, optional dialogue, versioned rubric, independent-review flag, binding and private draft revision. No prior verdict, trace attribution, model score or trigger. |
| `POST /reviews/draft` | Send `id`, `binding`, `revision` and `fields`. Use the returned revision on the next save. A stale revision or changed material returns 409. |
| `POST /reviews/confirm` | Add `confirmed: true` to the same envelope. Supply binary `verdict` and `openNote` in `fields`. First-pass failures also need `primaryFailure` (F1–F5), `correctedOutput`, a literal `phrase` and `check` (exclude, include or once). A failed red/green check returns 422 without consuming the item. Identical retries return the same case ID. |
| `GET /admin/review-sets` | Lists counts and rubric fingerprints by version. Append `/<fingerprint>` to download independently agreed records for that rubric. Empty exports fail closed. |

`GET /admin/queue` returns pending and annotated triage clusters (`id`, `queueId`, `taskId`, `threadId`, `stepIndex`, `traceId`, `text`, `reasons`, `sourceBucket`, `status`, `createdAt`, `updatedAt`); `?sort=priority` ranks unlabelled items first using multi-signal, novelty and uncertainty scoring (`rankUnlabelledQueue` in `app/server/triage.mjs`). Deterministic Tier 1 L1/engineering failures (`REPLAY_TAPE_MISSING`, `OUTPUT_FORMAT_INVALID`, `CHECK_FAILED`, `EXTERNAL_AGENT_*`, etc.) increment `knownL1Errors` counters and are never auto-enqueued into `triage`. Unclassified failures retain their trace and enter review as `task_failed` or `task_unconfirmed`. With the [default thresholds](env-and-config.md), Tier 2 implicit anomalies (`revise_gte_2`, `user_cancelled`, `length_truncated`, `context_bloat` for tool payloads > 16,384 bytes, `high_edit_distance` for adopted artifacts with `editDistance >= 0.30`) merge their reasons onto the existing cluster row alongside `explicit_negative_feedback` without duplicating queue items.

Use `GET /admin/queue?view=blind` and `GET /admin/queue/:id?view=blind` for the console's initial read. The list returns identity and status. The detail projection contains just `id`, `status`, `input` and `output`. The presentation reduces anchoring. Administrators can still switch views and see their other authorized records. A blind view alone cannot establish independent gold labels.

In convergent review, the priority sort exposes signal weight, multi-signal bonus, novelty, uncertainty and the number of pending items with that signature. The system merges signals for a step while keeping different users separate. The summary shows recent known L1 failures, manual classifications, verified regression counts and calibration candidates by rubric. Sampling remains a separate tier.

The detail's `attribution` links hypotheses to same-trace spans or to verified parent events from the [acquisition ledger](acquisition-campaign.md). Look at the actual receipt before assigning a failure category. Failed spans are observations. Missing spans, partial snapshots and unmatched signals limit what can be inferred. No suggested category is applied to an annotation automatically.

`GET /admin/queue/:id` returns the queue item with redacted task/trace context, `reasons` and `sourceBucket`. When `sourceBucket` is `"comparison_review"`, the response also includes `comparison` (`reviewId`, `baselineRunId`, `candidateRunId`, `caseId`, `roleScope`, `decision`, `primaryFailure`, `note`, `baselineRun`, `candidateRun`, `before`, `after`, `baselineOutput`, `candidateOutput`) so maintainers can annotate directly from a comparison review. `POST /admin/annotations` accepts `{mode:"blind"|"convergent",primaryFailure,secondaryTags,targetDataset:"regression"|"calibration",addedNewCategory?,modifiedCategoryBoundary?}` alongside the binary verdict, open note, corrected output and `assertionSpec`. Omitted `targetDataset` means regression: its L1 spec needs `expectedStatus` and at least one executable skill, text or document check. Calibration needs an L2 spec with nonempty `rubric: {id,version,instruction}`. Both destinations are retained by `GET /admin/dataset` and dataset export; Run L1 excludes calibration cases. Blind review hides taxonomy and does not accept a supplied primary failure. Convergent failure requires exactly one F1–F5 code, and each convergent annotation appends an audit row to `saturation_log` in `eval-trace.sqlite` recording `addedNewCategory` and `modifiedCategoryBoundary` (both default `false`). The corrected answer is one acceptable solution, not an exact-match target.

Automatic samples (10% per stratum by default) have `sourceBucket:"stratified_positive_sample"` and a `sampling` receipt with method, stratum and rate. Queue detail includes the adoption distance and method when available. See the [review workflow](../playbook/01-error-analysis-and-saturation.md).

`GET /admin/triage/summary` returns `{policy,knownL1Errors:{total,byCode},queue:{total,pending,annotated,byBucket,byReason},saturation:{totalConvergentReviews,consecutiveCleanReviews,windowSize,minBase,saturated,reason},tddVerification}` from `eval-trace.sqlite` (optional positive integer query params `minBase` and `windowSize`, defaulting to `30` and `18`). `POST /admin/triage/sample-green` accepts `{count?:1..20,seed?:integer|string}` (default `count=5`, `seed=0`) and deterministically samples completed, zero-error, unqueued tasks into `triage` with `sourceBucket:"weekly_green_audit"` and `reasons:["green_baseline_audit"]`; repeating the same `(seed,count)` is idempotent.

`POST /admin/cases/verify-tdd` accepts `{caseId,candidateOutput?}` for a saved L1 regression case (`409 TDD_REQUIRES_REGRESSION_CASE` for calibration cases). It runs `verifyCaseRedGreen` (`app/eval/tdd-verify.mjs`) against the originating failed turn snapshot (Red light: must fail, otherwise returns `reasonCode:"ASSERTION_TOO_WEAK_PASSED_ON_BADCASE"`) and against `candidateOutput` or `correctedOutput` (Green light: must pass, otherwise returns `reasonCode:"ASSERTION_REJECTED_CORRECTED_OUTPUT"`), persists `tdd_status` (`verified_red_green` or `failed_tdd`) on the case row, and returns `{caseId,tddStatus,passed,redLightCaughtFailure,greenLightPassedFix,reasonCode,red,green}`.

## Reviewed datasets

As admin, open Diagnostics, select a queue item and record the verdict, review note and corrected answer. Choose a destination and add optional slices. The server binds each review to the authenticated reviewer. Repeating an identical annotation reuses its case. Changing an existing annotation returns 409.

`POST /admin/annotations` supports `tier` (`simple`, `medium`, `complex`), `caseType` (`requirement_acceptance`, `redline`) and `tags` (up to 20 unique nonempty strings of up to 64 characters). These optional dataset slices are separate from failure taxonomy tags.

`GET /admin/dataset` returns the reviewed cases, including `tddStatus`. In Reviewed datasets, choose the export content and version. The admin-only `POST /admin/dataset/export` accepts a JSON body or a single `target` query parameter. Conflicting or unknown targets return 400.

| Target | Download | Use |
| --- | --- | --- |
| `all` or empty request | Original mixed `cases` archive and SHA-256 | Retain review history and build typed datasets locally |
| `regression` | L1 `cases` with executable checks | Replay matching fixtures and review failures |
| `calibration` | L2 `records` with rubric, input and candidate hashes, labels and review receipts | Prepare independent human review. Live calibration remains blocked |
| `optimization` | Disjoint `splits.train`, `splits.val`, `splits.holdout` from regression cases | Materialize the three JSON files for the Node.js optimizer |

A targeted body may set `datasetVersion` (default `0.1.0`). Optimization also accepts `ratios`, `minPerSplit` and `seed`. The aliases `optimizer` and `dspy` produce the same Node.js format. See [dataset commands](cli-commands.md#export-and-verify-reviewed-data) for the split rules and file verification.

The exporter rejects empty targets, detectable secrets, contact information and personal home paths. Review the content before sharing because these checks cover known patterns only. The audit log records the target, version where applicable, counts and hashes. All targeted files retain `eligibleForLive: false`. A successful export alone grants no live evaluation admission.

## Lightweight rollout and A/B adoption

The Canary/Shadow/A-B funnel lives in `app/server/rollout.mjs` over the same `eval-trace.sqlite` file. A single `rollout_policies` row per agent adds no new environment variable or CLI flag. With no active policy (`mode:"off"`) session creation and task dispatch keep the previous stable binding, so replay behaviour is unchanged.

`POST /admin/rollout` (administrator only) accepts `{experimentId,mode:"off"|"shadow"|"canary"|"ab_50_50"|"full",canaryWeightPct,stableVersion,canaryVersion,whitelistUsers,currency,unitAdoptedValue,windowStart,windowEnd,thresholds:{minSamples,maxErrorRate,maxReviewRate,maxP95Ms,maxAvgCost},minUsersPerArm,minTasksPerArm,baselineRate,mde}`. Rollout configuration is local/replay friendly and does not impose a wall-clock dwell lock; blocked hashes remain enforced. `GET /admin/rollout` returns the policy, verified `versions`, `guardrails` and `cohort {stable,canary,whitelistExcluded}`.

`POST /sessions` resolves a variant as `SHA-256(instanceId + ':' + experimentId + ':' + ownerId) mod 100`, persists `agent_variant`, `agent_hash`, `experiment_id` and `is_whitelist`, and stays sticky for the session. Whitelisted owners always receive the canary variant and are marked so A/B statistics exclude them. `GET /sessions` exposes those fields for inspection.

Before any new turn (`POST /messages`, `/tasks/revise`, `/tasks/confirm`) the cached `blocked_hashes` are consulted in memory. A bound session whose hash was halted receives `409 {error:"CANARY_ROLLED_BACK",stableVersion}`. `POST /admin/rollout/rollback` sets `mode:"off"`, clears `canary_weight_pct`, increments `rollback_epoch`, appends the canary hash to `blocked_hashes` and invalidates the cache; the halt path performs no I/O and stays below one millisecond.

A `shadow` policy may launch the canary variant in an ephemeral temporary directory with `isShadow:true` when spare owner capacity exists. Shadow work never writes the user workspace, never enters user task/usage ledgers and never charges the token budget.

`GET /admin/ab-metrics` aggregates terminal cohort tasks inside `[windowStart,windowEnd)`, excludes whitelist, shadow and evaluation-trial accounts, and feeds `summarizeGuardrails` (`app/eval/guardrails.mjs`) plus `computeABEvidence` (`app/eval/ab-statistics.mjs`). It returns `{status:"measured"|"insufficient"|"unavailable",guardrails,evidence,reasonCodes}`. Guardrail breaches trigger an automatic rollback before the next dispatch. `POST /admin/ab-metrics/simulate` accepts an optional supplied `tasks` array or synthetic knobs such as `{stableUsers,canaryUsers,stableAdoptionRate,canaryAdoptionRate,tasksPerUser,unitValue,cost}` and runs `computeABEvidence` with `allowFixtures:true`. Simulation always reports `provenance:"fixture-analysis-only"` and `canPromote:false`; it can exercise Wilson intervals, cluster-permutation p-values and True Token ROI at zero model spend but never promotes a candidate.

## Evaluation

`GET /admin/evals` returns `{runs,capabilities,pareto}`. Runs carry real status, stage, source, sampleCount, passed, failed, cost basis and available calibration/version provenance. The latest admitted live result is exposed as `pareto:{available,source,candidates,reasonCodes,runId?}`; each frontier entry is a candidate metric object with `id`, `accuracy`, `coverage`, `p95LatencyMs` and `costPerValid` in the run currency. When no admitted evidence exists, `available` is false and `reasonCodes` explains why. `POST /admin/evals` accepts `{stage:"L1"|"security"|"L2"|"L3"}`. L1 and application-security use key-free isolated runs; missing live calibration or reviewed cases returns 409 with a specific reason and does not invoke a paid model.

Before-vs-After run snapshots and maintainer reviews live in `eval_run_records` and `comparison_reviews` inside the same `eval-trace.sqlite` file (`app/server/comparisons.mjs`). All five comparison endpoints require administrator authentication (`403 ADMIN_REQUIRED` otherwise):

- `GET /admin/evals/runs?agentId=&datasetSha256=&limit=` returns `{runs}` with lightweight run metadata (`id`, `label`, `agentId`, `variant`, `gitRef`, `provider`, `provenance`, `datasetId`, `datasetSha256`, `repeatK`, `summary`, `createdAt`) and omits `cases_json`.
- `POST /admin/evals/runs/import` accepts either `kind:"eval-compare"` (splits into `baseline` and `candidate` rows in one transaction, returning `{kind,baselineRunId,candidateRunId,baseline,candidate}`) or `kind:"eval-run"` (writes one row, returning `{kind,runId,run}`). Payloads above 8 MiB are rejected (`413`). Stored text passes through the runtime redactor; `case.output` and `roleStep.output` are truncated to 32 KiB and artifact `preview` strings to 16 KiB with `truncated:true` whenever clipped.
- `GET /admin/evals/compare?baselineRunId=&candidateRunId=&bucket=&role=` aligns shared cases by `id` and returns `{baseline,candidate,compatibility:{sameDataset,sharedCount,baselineOnlyIds,candidateOnlyIds,provenanceMismatch},kpiDelta,counts:{all,regressed,stillFailing,fixed,passing},availableRoles,filters,cases}`. `kpiDelta` reports `{before,after,delta}` for `l1PassRate`, `passAllK`, `reviseRetentionRate`, `p95LatencyMs`, `totalInputTokens`, `totalOutputTokens`, `totalCost`, `costPerValid` and `currency`. Cases sort in attention order (`regressed` → `stillFailing` → `fixed` → `passing`, tie-breaking by case `id`) with saved review badges attached.
- `GET /admin/evals/compare/case?baselineRunId=&candidateRunId=&caseId=` returns full left/right case detail (`before`, `after`, including `output`, `checks`, `failures`, `roleSteps`, `usage`, `elapsedMs`) and all saved `reviews` for that case.
- `POST /admin/evals/compare/review` accepts `{baselineRunId,candidateRunId,caseId,roleScope?,decision:"improved"|"regressed"|"needs_work"|"same",primaryFailure?,note,enqueueTriage?}` and upserts `comparison_reviews` with redacted notes and a `platform_audit` entry. When `enqueueTriage:true`, the same transaction inserts or updates a linked `triage` row with `sourceBucket:"comparison_review"` and `reasons:["comparison_<decision>"]`.

The [real video run protocol](real-video-runs.md) adds administrator-only raw media staging (`PUT /admin/evals/video-media/staging/<sha256>`), manifest import (existing `POST /admin/evals/runs/import` or `POST /admin/evals/video-runs/import`), and authenticated committed-media reads (`GET` or `HEAD /admin/evals/video-media/<sha256>`, with single HTTP Range support). Video manifests enter the same `eval_run_records` comparison storage; case details include the per-variant metadata in `case.video`.

`GET /admin/flywheel` returns known signal/filter/hydration/outbox/annotation counts, `knownL1Errors`, `triageBuckets`, live `saturation` progress and `tddVerification` counts with a source label. Saved regression cases and committed repository assertions are distinct counters.

## Browser expectations

Keep the existing main journey, mobile width and safe text rendering. A real default replay run can exercise diagnostics, feedback, export, L1/security reports and unavailable Pareto evidence. Native and external modes show their actual provider, billing and telemetry state. No panel fills missing data with the design mockup's numbers.
