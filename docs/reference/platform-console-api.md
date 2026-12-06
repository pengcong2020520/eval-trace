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

## Evaluation

`GET /admin/evals` returns `{runs,capabilities,pareto}`. Runs carry real status, stage, source, sampleCount, passed, failed, cost basis and available calibration/version provenance. The latest admitted live result is exposed as `pareto:{available,source,candidates,reasonCodes,runId?}`; each frontier entry is a candidate metric object with `id`, `accuracy`, `coverage`, `p95LatencyMs` and `costPerValid` in the run currency. When no admitted evidence exists, `available` is false and `reasonCodes` explains why. `POST /admin/evals` accepts `{stage:"L1"|"security"|"L2"|"L3"}`. L1 and application-security use key-free isolated runs; missing live calibration or reviewed cases returns 409 with a specific reason and does not invoke a paid model.

`GET /admin/flywheel` returns known signal/filter/hydration/outbox/annotation counts, `knownL1Errors`, `triageBuckets`, live `saturation` progress and `tddVerification` counts with a source label. Saved regression cases and committed repository assertions are distinct counters.

## Browser expectations

Keep the existing main journey, mobile width and safe text rendering. A real default replay run can exercise diagnostics, feedback, export, L1/security reports and unavailable Pareto evidence. Native and external modes show their actual provider, billing and telemetry state. No panel fills missing data with the design mockup's numbers.
