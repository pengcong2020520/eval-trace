# Integrated console contracts

Status: implemented server contracts. HTTP acceptance covers owner checks, durable state, previews, adoption, annotations, evaluation jobs and flywheel delivery. The console package adds the corresponding views.

## Reader and purpose

This reference is for developers connecting the three consoles. It defines payloads without substituting simulated counters for live results. Unavailable values are null and carry a reason code. Authentication and owner checks apply to every data endpoint; administrative endpoints require the server-resolved administrator.

## Workbench

`GET /workbench` returns viewer, mode, storageMode, agent version/hash, workflow `{id,steps}`, selectedModel, modelSource, runtime `{activeOwners,limit}`, budget `{period,inputTokens,outputTokens,limitTokens,percent,downgraded,exceeded,cashCost,currency}` and capabilities `{proposals,previews,adoption}`. Costs retain their configured currency and source fields.

Existing session, task, event, upload, workspace and feedback endpoints remain compatible. Session search uses `GET /sessions?q=`. Latest task states include queued/running/waiting/completed/needs-review/failed/cancelled/unconfirmed. Controls act only on the current owner's task. Retry is available for failed, needs-review and unconfirmed tasks. Submission retries reuse the original clientMessageId.

`POST /tasks/propose` accepts `{threadId,sourceTaskId,workflow,params,reason}` and returns `{taskId,status:"proposed"}`. A session has at most three pending proposals. `POST /tasks/confirm` authorizes a proposal only within the current user's actual resource permissions; the model cannot approve it. Cancel removes its ability to dispatch.

`POST /previews` accepts `{path}` and returns `{url,sha256,expiresAt}`. A preview capability is short-lived and bound to the owner, path and current content hash. A changed/expired artifact returns 410. Preview content uses a restricted CSP. `POST /tasks/adopt` accepts `{threadId,taskId,path,sha256}` and returns `{adopted:true,sha256,editDistance,editDistanceMethod}`. Unknown or oversized edit distance is null; it is never recorded as zero.

Text uploads use `md`, `txt`, `json` or `csv`, remain at most 256 KiB each and preserve immutable original-byte hashes.

## Diagnostics and annotation

`GET /traces?threadId=` returns `{traces:[{turnId,taskId,stepIndex,traceId,spanId,links,elapsedMs,queueWaitMs,source,snapshot,truncated,reasoningMode}]}`. The owner can inspect only their session. Reasoning modes are raw, summary or unavailable; no summary is labeled raw. Generation and tool children retain payload/fed byte counts and redaction/truncation flags.

`GET /admin/queue` returns pending and annotated triage clusters (`id`, `queueId`, `taskId`, `threadId`, `stepIndex`, `traceId`, `text`, `reasons`, `sourceBucket`, `status`, `createdAt`, `updatedAt`); `?sort=priority` ranks unlabelled items first using multi-signal, novelty and uncertainty scoring (`rankUnlabelledQueue` in `app/server/triage.mjs`). Deterministic Tier 1 L1/engineering failures (`REPLAY_TAPE_MISSING`, `OUTPUT_FORMAT_INVALID`, `CHECK_FAILED`, `EXTERNAL_AGENT_*`, etc.) increment `knownL1Errors` counters and are never auto-enqueued into `triage`. Tier 2 implicit anomalies (`revise_gte_2`, `user_cancelled`, `length_truncated`, `context_bloat` for tool payloads > 16,384 bytes, `high_edit_distance` for adopted artifacts with `editDistance >= 0.30`) merge their reasons onto the existing cluster row alongside `explicit_negative_feedback` without duplicating queue items.

`GET /admin/queue/:id` returns the queue item with redacted task/trace context, `reasons` and `sourceBucket`. `POST /admin/annotations` accepts `{mode:"blind"|"convergent",primaryFailure,secondaryTags,targetDataset:"regression"|"calibration",addedNewCategory?,modifiedCategoryBoundary?}` alongside the binary verdict, open note, corrected output and `assertionSpec`. Omitted `targetDataset` means regression: its L1 spec needs `expectedStatus` and at least one executable skill, text or document check. Calibration needs an L2 spec with nonempty `rubric: {id,version,instruction}`. Both destinations are retained by `GET /admin/dataset` and dataset export; Run L1 excludes calibration cases. Blind review hides taxonomy and does not accept a supplied primary failure. Convergent failure requires exactly one F1–F5 code, and each convergent annotation appends an audit row to `saturation_log` in `eval-trace.sqlite` recording `addedNewCategory` and `modifiedCategoryBoundary` (both default `false`). The corrected answer is one acceptable solution, not an exact-match target.

`GET /admin/triage/summary` returns `{knownL1Errors:{total,byCode},queue:{total,pending,annotated,byBucket,byReason},saturation:{totalConvergentReviews,consecutiveCleanReviews,windowSize,minBase,saturated,reason},tddVerification}` from `eval-trace.sqlite` (optional positive integer query params `minBase` and `windowSize`, defaulting to `30` and `18`). `POST /admin/triage/sample-green` accepts `{count?:1..20,seed?:integer|string}` (default `count=5`, `seed=0`) and deterministically samples completed, zero-error, unqueued tasks into `triage` with `sourceBucket:"weekly_green_audit"` and `reasons:["green_baseline_audit"]`; repeating the same `(seed,count)` is idempotent.

`POST /admin/cases/verify-tdd` accepts `{caseId,candidateOutput?}` for a saved L1 regression case (`409 TDD_REQUIRES_REGRESSION_CASE` for calibration cases). It runs `verifyCaseRedGreen` (`app/eval/tdd-verify.mjs`) against the originating failed turn snapshot (Red light: must fail, otherwise returns `reasonCode:"ASSERTION_TOO_WEAK_PASSED_ON_BADCASE"`) and against `candidateOutput` or `correctedOutput` (Green light: must pass, otherwise returns `reasonCode:"ASSERTION_REJECTED_CORRECTED_OUTPUT"`), persists `tdd_status` (`verified_red_green` or `failed_tdd`) on the case row, and returns `{caseId,tddStatus,passed,redLightCaughtFailure,greenLightPassedFix,reasonCode,red,green}`.

`GET /admin/dataset` returns reviewed cases (including `tddStatus`). `POST /admin/dataset/export` creates an authenticated downloadable dataset with executable assertions and provenance. Exported cases must be evaluated by the regression run; they are not a decorative counter.

## Lightweight rollout and A/B adoption

The Canary/Shadow/A-B funnel lives in `app/server/rollout.mjs` over the same `eval-trace.sqlite` file. A single `rollout_policies` row per agent adds no new environment variable or CLI flag. With no active policy (`mode:"off"`) session creation and task dispatch keep the previous stable binding, so replay behaviour is unchanged.

`POST /admin/rollout` (administrator only) accepts `{experimentId,mode:"off"|"shadow"|"canary"|"ab_50_50"|"full",canaryWeightPct,stableVersion,canaryVersion,whitelistUsers,currency,unitAdoptedValue,windowStart,windowEnd,thresholds:{minSamples,maxErrorRate,maxReviewRate,maxP95Ms,maxAvgCost},minUsersPerArm,minTasksPerArm,baselineRate,mde}`. Rollout configuration is local/replay friendly and does not impose a wall-clock dwell lock; blocked hashes remain enforced. `GET /admin/rollout` returns the policy, verified `versions`, `guardrails` and `cohort {stable,canary,whitelistExcluded}`.

`POST /sessions` resolves a variant as `SHA-256(instanceId + ':' + experimentId + ':' + ownerId) mod 100`, persists `agent_variant`, `agent_hash`, `experiment_id` and `is_whitelist`, and stays sticky for the session. Whitelisted owners always receive the canary variant and are marked so A/B statistics exclude them. `GET /sessions` exposes those fields for inspection.

Before any new turn (`POST /messages`, `/tasks/revise`, `/tasks/confirm`) the cached `blocked_hashes` are consulted in memory. A bound session whose hash was halted receives `409 {error:"CANARY_ROLLED_BACK",stableVersion}`. `POST /admin/rollout/rollback` sets `mode:"off"`, clears `canary_weight_pct`, increments `rollback_epoch`, appends the canary hash to `blocked_hashes` and invalidates the cache; the halt path performs no I/O and stays below one millisecond.

A `shadow` policy may launch the canary variant in an ephemeral temporary directory with `isShadow:true` when spare owner capacity exists. Shadow work never writes the user workspace, never enters user task/usage ledgers and never charges the token budget.

`GET /admin/ab-metrics` aggregates terminal cohort tasks inside `[windowStart,windowEnd)`, excludes whitelist, shadow and evaluation-trial accounts, and feeds `summarizeGuardrails` (`app/eval/guardrails.mjs`) plus `computeABEvidence` (`app/eval/ab-statistics.mjs`). It returns `{status:"measured"|"insufficient"|"unavailable",guardrails,evidence,reasonCodes}`. Guardrail breaches trigger an automatic rollback before the next dispatch. `POST /admin/ab-metrics/simulate` accepts an optional supplied `tasks` array or synthetic knobs such as `{stableUsers,canaryUsers,stableAdoptionRate,canaryAdoptionRate,tasksPerUser,unitValue,cost}` and runs `computeABEvidence` with `allowFixtures:true`. Simulation always reports `provenance:"fixture-analysis-only"` and `canPromote:false`; it can exercise Wilson intervals, cluster-permutation p-values and True Token ROI at zero model spend but never promotes a candidate.

## Evaluation

`GET /admin/evals` returns `{runs,capabilities,pareto}`. Runs carry real status, stage, source, sampleCount, passed, failed, cost basis and available calibration/version provenance. The latest admitted live result is exposed as `pareto:{available,source,candidates,reasonCodes,runId?}`; each frontier entry is a candidate metric object with `id`, `accuracy`, `coverage`, `p95LatencyMs` and `costPerValid` in the run currency. When no admitted evidence exists, `available` is false and `reasonCodes` explains why. `POST /admin/evals` accepts `{stage:"L1"|"security"|"L2"|"L3"}`. L1 and application-security use key-free isolated runs; missing live calibration or reviewed cases returns 409 with a specific reason and does not invoke a paid model.

`GET /admin/flywheel` returns known signal/filter/hydration/outbox/annotation counts, `knownL1Errors`, `triageBuckets`, live `saturation` progress and `tddVerification` counts with a source label. Saved regression cases and committed repository assertions are distinct counters.

## Browser expectations

Keep the existing main journey, mobile width and safe text rendering. A real default replay run can exercise diagnostics, feedback, export, L1/security reports and unavailable Pareto evidence. Native and external modes show their actual provider, billing and telemetry state. No panel fills missing data with the design mockup's numbers.
