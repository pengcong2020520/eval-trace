# Integrated console contracts

Connect the Workbench, Diagnostics and Evaluation consoles to these implemented server contracts. Every payload reports real state without substituting simulated counters for live results, and unavailable values return `null` alongside a reason code. HTTP acceptance covers owner checks, durable state, previews, adoption, annotations, evaluation jobs and flywheel delivery, while the console package provides the matching views.

Authentication and owner checks guard every data endpoint. Administrative endpoints require the server-resolved administrator.

## Workbench

`GET /workbench` returns viewer, mode, storageMode, agent version/hash, workflow `{id,steps}`, selectedModel, modelSource, runtime `{activeOwners,limit}`, budget `{period,inputTokens,outputTokens,limitTokens,percent,downgraded,exceeded,cashCost,currency}` and capabilities `{proposals,previews,adoption}`. Costs preserve their configured currency and source fields.

Existing session, task, event, upload, workspace and feedback endpoints stay compatible. Session search runs through `GET /sessions?q=`. Latest task states cover `queued`, `running`, `waiting`, `completed`, `needs-review`, `failed`, `cancelled` and `unconfirmed`. Controls act strictly on the current owner's task. Retry applies to `failed`, `needs-review` and `unconfirmed` tasks, and submission retries reuse the original `clientMessageId`.

| Endpoint | Request and response contract | Limits and enforcement |
| --- | --- | --- |
| `POST /tasks/propose` | Accepts `{threadId,sourceTaskId,workflow,params,reason}` and returns `{taskId,status:"proposed"}` | At most three pending proposals per session |
| `POST /tasks/confirm` | Authorizes a proposal within the user's actual resource permissions | The model cannot approve it, and cancel disables dispatch |
| `POST /previews` | Accepts `{path}` and returns `{url,sha256,expiresAt}` | Short-lived, bound to owner, path and current hash. Changed or expired artifacts return `410` and enforce a restricted CSP |
| `POST /tasks/adopt` | Accepts `{threadId,taskId,path,sha256,editedText?}` and returns `{adopted:true,sha256,editDistance,editDistanceMethod}` | First adoption binds the receipt. Repeats return the same distance with `duplicate:true`. Differing texts above 2,000 characters per input or 1,000,000 cells return `null` |

In the Workbench, users can edit a copy before adopting. The server stores only the distance and method beside the artifact identity. Text uploads accept `md`, `txt`, `json` or `csv`, stay at or below 256 KiB each and keep immutable original-byte hashes.

## Operations trace search

At `/ops#compare`, administrators can compare two imported conversations side by side. `GET /admin/ops/comparisons` pairs matching scenario fingerprints and lead IDs from the latest 50 imports for that account. Each distinct version contributes its first import in that window. Adjacent versions follow import order. Routed experiments stay in the pilot view. The summary uses the first diagnostic attempt and counts L2 flags only for pairs with two valid judgments. Filters narrow the conversation list while the metrics retain the full cohort. A link with `?pair=<second trace ID>#compare` reopens that pair after login.


Open `/ops#traces` as an administrator. `GET /admin/ops/traces` returns one summary per decision from the signed-in account’s latest 50 acquisition imports and 200 primary application steps. Filter by platform, version or outcome, then use `GET /admin/ops/trace?id=…` to inspect the selected trace. The index omits prompts, replies and credentials. Imported steps can include `execution.providerCalls` with request offsets, setup time, response header and body durations, HTTP status and completeness. Missing timing data stays unknown.

## Diagnostics and annotation

`GET /traces?threadId=` returns `{traces:[{turnId,taskId,stepIndex,traceId,spanId,links,elapsedMs,queueWaitMs,source,snapshot,truncated,reasoningMode}]}` scoped to the owner's session. Reasoning modes are `raw`, `summary` or `unavailable`. No summary is ever labeled `raw`. Generation and tool children retain payload/fed byte counts alongside redaction and truncation flags.

### Blind review workspace

The [standalone blind review page](../guides/prepare-human-review.md) at `/review` has its own restricted API. Reviewers have access to the four `/reviews/` routes and their own authentication endpoints. The final row is administrator-only. Administrators can use both consoles.

| Method and path | Contract |
| --- | --- |
| `GET /reviews/queue` | Returns opaque queue IDs, personal draft flags and the signed-in user's completed count. The ordering is independent of anomaly priority. |
| `GET /reviews/items/<id>` | Returns redacted input, output, optional dialogue, versioned rubric, independent-review flag, binding and private draft revision. No prior verdict, trace attribution, model score or trigger. |
| `POST /reviews/draft` | Send `id`, `binding`, `revision` and `fields`. Use the returned revision on the next save. A stale revision or changed material returns 409. |
| `POST /reviews/confirm` | Add `confirmed: true` to the same envelope. Supply binary `verdict` and `openNote` in `fields`. First-pass failures also need `primaryFailure` (F1–F5), `correctedOutput`, a literal `phrase` and `check` (exclude, include or once). A failed red/green check returns 422 without consuming the item. Identical retries return the same case ID. |
| `GET /admin/review-sets` | Lists counts and rubric fingerprints by version. Append `/<fingerprint>` to download independently agreed records for that rubric. Empty exports fail closed. |

### Queue routing and priority

`GET /admin/queue` returns pending and annotated triage clusters (`id`, `queueId`, `taskId`, `threadId`, `stepIndex`, `traceId`, `text`, `reasons`, `sourceBucket`, `status`, `createdAt`, `updatedAt`). Adding `?sort=priority` ranks unlabelled items first via multi-signal, novelty and uncertainty scoring (`rankUnlabelledQueue` in `app/server/triage.mjs`).

- Deterministic Tier 1 L1/engineering failures (`REPLAY_TAPE_MISSING`, `OUTPUT_FORMAT_INVALID`, `CHECK_FAILED`, `EXTERNAL_AGENT_*`, etc.) increment `knownL1Errors` counters and never auto-enqueue into `triage`.
- Unclassified failures retain their trace and enter review as `task_failed` or `task_unconfirmed`.
- Under the [default thresholds](env-and-config.md), Tier 2 implicit anomalies (`revise_gte_2`, `user_cancelled`, `length_truncated`, `context_bloat` for tool payloads > 16,384 bytes, `high_edit_distance` for adopted artifacts with `editDistance >= 0.30`) merge their reasons onto the existing cluster row alongside `explicit_negative_feedback` without duplicating queue items.
- Automatic samples (10% per stratum by default) carry `sourceBucket:"stratified_positive_sample"` and a `sampling` receipt with method, stratum and rate.

### Blind and convergent review

Start console reads with `GET /admin/queue?view=blind` and `GET /admin/queue/:id?view=blind`. The list returns identity and status, and the detail projection exposes only `id`, `status`, `input` and `output`. This reduces anchoring, though administrators can still switch views and inspect their other authorized records. Blind view alone never establishes independent gold labels.

In convergent review, priority sort exposes signal weight, multi-signal bonus, novelty, uncertainty and the pending count sharing that signature. Signals merge for a step while keeping different users separate. The summary displays recent known L1 failures, manual classifications, verified regression counts and calibration candidates by rubric. Sampling stays a separate tier.

### Queue detail and annotations

`GET /admin/queue/:id` returns the queue item with redacted task/trace context, `reasons` and `sourceBucket`. When `sourceBucket` is `"comparison_review"`, it also includes `comparison` (`reviewId`, `baselineRunId`, `candidateRunId`, `caseId`, `roleScope`, `decision`, `primaryFailure`, `note`, `baselineRun`, `candidateRun`, `before`, `after`, `baselineOutput`, `candidateOutput`) so maintainers can annotate directly from a comparison review. Queue detail includes adoption distance and method when available.

`attribution` links hypotheses to same-trace spans or to verified parent events from the [acquisition ledger](acquisition-campaign.md). Inspect the actual receipt before assigning a failure category. Failed spans are observations, and missing spans, partial snapshots and unmatched signals limit what can be inferred. No suggested category is applied automatically.

`POST /admin/annotations` accepts `{mode:"blind"|"convergent",primaryFailure,secondaryTags,targetDataset:"regression"|"calibration",addedNewCategory?,modifiedCategoryBoundary?}` together with the binary verdict, open note, corrected output and `assertionSpec`.

- Omitting `targetDataset` selects regression, whose L1 spec requires `expectedStatus` and at least one executable skill, text or document check.
- Calibration requires an L2 spec with nonempty `rubric: {id,version,instruction}`.
- Both destinations persist through `GET /admin/dataset` and dataset export. Run L1 excludes calibration cases.
- Blind review hides taxonomy and rejects any supplied primary failure.
- Convergent failure requires exactly one F1–F5 code. Each convergent annotation appends an audit row to `saturation_log` in `eval-trace.sqlite` recording `addedNewCategory` and `modifiedCategoryBoundary` (both default `false`).
- The corrected answer captures one acceptable solution without imposing exact-match grading.

Follow the [review workflow](../playbook/01-error-analysis-and-saturation.md) for the full review sequence.

### Triage summary, green audits and TDD checks

- `GET /admin/triage/summary` reads `{policy,knownL1Errors:{total,byCode},queue:{total,pending,annotated,byBucket,byReason},saturation:{totalConvergentReviews,consecutiveCleanReviews,windowSize,minBase,saturated,reason},tddVerification}` from `eval-trace.sqlite`. Optional positive integer query parameters `minBase` and `windowSize` default to `30` and `18`.
- `POST /admin/triage/sample-green` accepts `{count?:1..20,seed?:integer|string}` (default `count=5`, `seed=0`) and deterministically samples completed, zero-error, unqueued tasks into `triage` with `sourceBucket:"weekly_green_audit"` and `reasons:["green_baseline_audit"]`. Repeating the same `(seed,count)` is idempotent.
- `POST /admin/cases/verify-tdd` accepts `{caseId,candidateOutput?}` for a saved L1 regression case and returns `409 TDD_REQUIRES_REGRESSION_CASE` for calibration cases. It executes `verifyCaseRedGreen` (`app/eval/tdd-verify.mjs`) against the originating failed turn snapshot (Red light must fail, otherwise returning `reasonCode:"ASSERTION_TOO_WEAK_PASSED_ON_BADCASE"`) and against `candidateOutput` or `correctedOutput` (Green light must pass, otherwise returning `reasonCode:"ASSERTION_REJECTED_CORRECTED_OUTPUT"`). It persists `tdd_status` (`verified_red_green` or `failed_tdd`) on the case row and returns `{caseId,tddStatus,passed,redLightCaughtFailure,greenLightPassedFix,reasonCode,red,green}`.

## Reviewed datasets

Open Diagnostics as admin, pick a queue item, then record the verdict, review note, corrected answer, destination and optional slices. The server binds each review to the authenticated reviewer. Repeating an identical annotation reuses its case, and modifying an existing annotation returns `409`.

`POST /admin/annotations` supports optional dataset slices separate from failure taxonomy tags, including `tier` (`simple`, `medium`, `complex`), `caseType` (`requirement_acceptance`, `redline`) and `tags` (up to 20 unique nonempty strings of up to 64 characters).

`GET /admin/dataset` returns reviewed cases, including `tddStatus`. From Reviewed datasets, choose the export content and version. Administrator-only `POST /admin/dataset/export` accepts a JSON body or a single `target` query parameter, and conflicting or unknown targets return `400`.

| Target | Download | Use |
| --- | --- | --- |
| `all` or empty request | Original mixed `cases` archive and SHA-256 | Retain review history and build typed datasets locally |
| `regression` | L1 `cases` with executable checks | Replay matching fixtures and review failures |
| `calibration` | L2 `records` with rubric, input and candidate hashes, labels and review receipts | Prepare independent human review. Live calibration remains blocked |
| `optimization` | Disjoint `splits.train`, `splits.val`, `splits.holdout` from regression cases | Materialize the three JSON files for the Node.js optimizer |

A failure confirmed in `/review` has the same ID in both regression and calibration exports. The optimizer excludes these linked cases to protect independent calibration. Use `GET /admin/review-sets/<fingerprint>` for agreed eligible examples.

Targeted bodies may specify `datasetVersion` (default `0.1.0`). Optimization also accepts `ratios`, `minPerSplit` and `seed`. Aliases `optimizer` and `dspy` emit the same Node.js format. Check [dataset commands](cli-commands.md#export-and-verify-reviewed-data) for split rules and file verification.

> [!NOTE]
> The exporter rejects empty targets, detectable secrets, contact information and personal home paths. Review exported files manually because pattern checks cover known signatures only. The audit log records target, version where applicable, counts and hashes. Every targeted file retains `eligibleForLive: false`, so exporting alone never grants live evaluation admission.

## Lightweight rollout and A/B adoption

The Canary/Shadow/A-B funnel runs in `app/server/rollout.mjs` on top of the same `eval-trace.sqlite` file. One `rollout_policies` row per agent adds no new environment variable or CLI flag. When no policy is active (`mode:"off"`), session creation and task dispatch preserve the previous stable binding and keep replay behaviour unchanged.

- `POST /admin/rollout` (administrator only) accepts `{experimentId,mode:"off"|"shadow"|"canary"|"ab_50_50"|"full",canaryWeightPct,stableVersion,canaryVersion,whitelistUsers,currency,unitAdoptedValue,windowStart,windowEnd,thresholds:{minSamples,maxErrorRate,maxReviewRate,maxP95Ms,maxAvgCost},minUsersPerArm,minTasksPerArm,baselineRate,mde}`. Configuration stays local and replay friendly without a wall-clock dwell lock, while blocked hashes remain enforced.
- `GET /admin/rollout` returns the policy, verified `versions`, `guardrails` and `cohort {stable,canary,whitelistExcluded}`.
- `POST /sessions` resolves a variant via `SHA-256(instanceId + ':' + experimentId + ':' + ownerId) mod 100`, persists `agent_variant`, `agent_hash`, `experiment_id` and `is_whitelist`, and stays sticky for the session. Whitelisted owners always receive the canary variant and are marked so A/B statistics exclude them. `GET /sessions` exposes those fields for inspection.
- Before every new turn (`POST /messages`, `/tasks/revise`, `/tasks/confirm`), in-memory `blocked_hashes` are checked. A bound session whose hash was halted receives `409 {error:"CANARY_ROLLED_BACK",stableVersion}`.
- `POST /admin/rollout/rollback` sets `mode:"off"`, clears `canary_weight_pct`, increments `rollback_epoch`, appends the canary hash to `blocked_hashes` and invalidates the cache. That halt path performs zero I/O and stays below one millisecond.
- A `shadow` policy may launch the canary variant in an ephemeral temporary directory with `isShadow:true` when spare owner capacity exists. Shadow work never writes the user workspace, never enters user task/usage ledgers and never charges the token budget.
- `GET /admin/ab-metrics` aggregates terminal cohort tasks inside `[windowStart,windowEnd)`, excludes whitelist, shadow and evaluation-trial accounts, and feeds `summarizeGuardrails` (`app/eval/guardrails.mjs`) plus `computeABEvidence` (`app/eval/ab-statistics.mjs`). It returns `{status:"measured"|"insufficient"|"unavailable",guardrails,evidence,reasonCodes}`. Guardrail breaches trigger an automatic rollback before the next dispatch.
- `POST /admin/ab-metrics/simulate` accepts an optional supplied `tasks` array or synthetic knobs such as `{stableUsers,canaryUsers,stableAdoptionRate,canaryAdoptionRate,tasksPerUser,unitValue,cost}` and runs `computeABEvidence` with `allowFixtures:true`. Simulation always reports `provenance:"fixture-analysis-only"` and `canPromote:false`. It exercises Wilson intervals, cluster-permutation p-values and True Token ROI at zero model spend and never promotes a candidate.

## Evaluation

`GET /admin/evals` returns `{runs,capabilities,pareto}`. Runs report real status, stage, source, sampleCount, passed, failed, cost basis and available calibration/version provenance. The latest admitted live result appears as `pareto:{available,source,candidates,reasonCodes,runId?}`, where each frontier entry holds `id`, `accuracy`, `coverage`, `p95LatencyMs` and `costPerValid` in the run currency. When admitted evidence is absent, `available` is `false` and `reasonCodes` explains why.

`POST /admin/evals` accepts `{stage:"L1"|"security"|"L2"|"L3"}`. L1 and application-security execute key-free in isolation. Missing live calibration or reviewed cases returns `409` with a specific reason and never invokes a paid model.

### Before-vs-After comparison API

Snapshots and maintainer reviews live in `eval_run_records` and `comparison_reviews` inside `eval-trace.sqlite` (`app/server/comparisons.mjs`). All five endpoints require administrator authentication (`403 ADMIN_REQUIRED` otherwise).

- `GET /admin/evals/runs?agentId=&datasetSha256=&limit=` returns `{runs}` with lightweight run metadata (`id`, `label`, `agentId`, `variant`, `gitRef`, `provider`, `provenance`, `datasetId`, `datasetSha256`, `repeatK`, `summary`, `createdAt`) and omits `cases_json`.
- `POST /admin/evals/runs/import` accepts either `kind:"eval-compare"` (splits into `baseline` and `candidate` rows in one transaction, returning `{kind,baselineRunId,candidateRunId,baseline,candidate}`) or `kind:"eval-run"` (writes one row, returning `{kind,runId,run}`). Payloads above 8 MiB are rejected (`413`). Stored text passes through the runtime redactor. `case.output` and `roleStep.output` truncate at 32 KiB and artifact `preview` strings truncate at 16 KiB with `truncated:true` whenever clipped.
- `GET /admin/evals/compare?baselineRunId=&candidateRunId=&bucket=&role=` aligns shared cases by `id` and returns `{baseline,candidate,compatibility:{sameDataset,sharedCount,baselineOnlyIds,candidateOnlyIds,provenanceMismatch},kpiDelta,counts:{all,regressed,stillFailing,fixed,passing},availableRoles,filters,cases}`. `kpiDelta` reports `{before,after,delta}` for `l1PassRate`, `passAllK`, `reviseRetentionRate`, `p95LatencyMs`, `totalInputTokens`, `totalOutputTokens`, `totalCost`, `costPerValid` and `currency`. Cases sort in attention order (`regressed` → `stillFailing` → `fixed` → `passing`, tie-breaking by case `id`) with saved review badges attached.
- `GET /admin/evals/compare/case?baselineRunId=&candidateRunId=&caseId=` returns full left/right case detail (`before`, `after`, including `output`, `checks`, `failures`, `roleSteps`, `usage`, `elapsedMs`) and all saved `reviews` for that case.
- `POST /admin/evals/compare/review` accepts `{baselineRunId,candidateRunId,caseId,roleScope?,decision:"improved"|"regressed"|"needs_work"|"same",primaryFailure?,note,enqueueTriage?}` and upserts `comparison_reviews` with redacted notes and a `platform_audit` entry. When `enqueueTriage:true`, the same transaction inserts or updates a linked `triage` row with `sourceBucket:"comparison_review"` and `reasons:["comparison_<decision>"]`.

### Video runs and flywheel

The [real video run protocol](real-video-runs.md) adds administrator-only raw media staging (`PUT /admin/evals/video-media/staging/<sha256>`), manifest import (existing `POST /admin/evals/runs/import` or `POST /admin/evals/video-runs/import`), and authenticated committed-media reads (`GET` or `HEAD /admin/evals/video-media/<sha256>`, with single HTTP Range support). Video manifests enter the same `eval_run_records` comparison storage, and case details include per-variant metadata in `case.video`.

`GET /admin/flywheel` returns known signal/filter/hydration/outbox/annotation counts, `knownL1Errors`, `triageBuckets`, live `saturation` progress and `tddVerification` counts with a source label. Saved regression cases and committed repository assertions are distinct counters.

## Browser expectations

Preserve the existing main journey, mobile width and safe text rendering. A real default replay run exercises diagnostics, feedback, export, L1/security reports and unavailable Pareto evidence. Native and external modes show their actual provider, billing and telemetry state. No panel fills missing data with the design mockup's numbers.
