# Integrated console contracts

Status: implemented server contracts. HTTP acceptance covers owner checks, durable state, previews, adoption, annotations, evaluation jobs and release locks. The console package adds the corresponding views.

## Reader and purpose

This reference is for developers connecting the three consoles. It defines payloads without substituting simulated counters for live results. Unavailable values are null and carry a reason code. Authentication and owner checks apply to every data endpoint; administrative endpoints require the server-resolved administrator.

## Workbench

`GET /workbench` returns viewer, mode, storageMode, agent version/hash, selectedModel, modelSource, runtime `{activeOwners,limit,uid,isolationVerified}`, budget `{period,inputTokens,outputTokens,limitTokens,percent,downgraded,exceeded,cashCost,currency,listCost,reportedAllowance,subscriptionAllocation:null}` and capabilities `{images,proposals,previews,adoption}`. Costs and allowance have separate labels and source fields.

Existing session, task, event, upload, workspace and feedback endpoints remain compatible. Session search uses `GET /sessions?q=`. Latest task states include queued/running/waiting/completed/needs-review/failed/cancelled/unconfirmed. Controls act only on the current owner's task. Retry is available for failed, needs-review and unconfirmed tasks. Submission retries reuse the original clientMessageId.

`POST /tasks/propose` accepts `{threadId,sourceTaskId,workflow,params,reason}` and returns `{taskId,status:"proposed"}`. A session has at most three pending proposals. `POST /tasks/confirm` authorizes a proposal only within the current user's actual resource permissions; the model cannot approve it. Cancel removes its ability to dispatch.

`POST /previews` accepts `{path}` and returns `{url,sha256,expiresAt}`. A preview capability is short-lived and bound to the owner, path and current content hash. A changed/expired artifact returns 410. Preview content uses a restricted CSP. `POST /tasks/adopt` accepts `{threadId,taskId,path,sha256}` and returns `{adopted:true,sha256,editDistance,editDistanceMethod}`. Unknown or oversized edit distance is null; it is never recorded as zero.

Images are at most 5 MiB each, with supported MIME/magic and dimensions. The model must advertise the corresponding image capability. Unsupported replay images are rejected explicitly. Text uploads remain at most 256 KiB; all requests preserve immutable original-byte hashes.

## Diagnostics and annotation

`GET /traces?threadId=` returns `{traces:[{turnId,taskId,stepIndex,traceId,spanId,links,elapsedMs,queueWaitMs,source,snapshot,truncated,reasoningMode}]}`. The owner can inspect only their session. Reasoning modes are raw, summary or unavailable; no summary is labeled raw. Generation and tool children retain payload/fed byte counts and redaction/truncation flags.

`GET /admin/queue/:id` returns the queue item with redacted task/trace context, `stepIndex` and merged triage `reasons`. `POST /admin/annotations` extends the current payload with `{mode:"blind"|"convergent",primaryFailure,secondaryTags,targetDataset:"regression"|"calibration",tier?,tags?,caseType?}`. Blind review hides taxonomy and does not accept a supplied primary failure. Convergent failure requires exactly one F1–F5 code. The corrected answer is one acceptable solution, not an exact-match target.

`GET /admin/dataset` returns reviewed cases. `POST /admin/dataset/export` accepts an optional `{target:"all"|"regression"|"calibration"|"dspy",datasetVersion?,ratios?,minPerSplit?,seed?}` body (default `target:"all"` preserves the raw archive payload). `regression` maps cases for `app/eval/dataset.mjs`, `calibration` emits a judge-pending skeleton with `inputSha256`, `candidateSha256`, `reviewReceipt` and `eligibleForLiveCalibration:false` (never forging `human-review` gold), and `dspy` deduplicates by content fingerprint before splitting `train`/`val`/`holdout` JSONL payloads with a versioned manifest. Exported cases must be evaluated by the regression run; they are not a decorative counter.

## Evaluation and rollout

`GET /admin/evals` returns `{runs,capabilities,pareto}`. Runs carry real status, stage, source, sampleCount, passed, failed, cost basis and available calibration/version provenance. The latest admitted live result is exposed as `pareto:{available,source,candidates,reasonCodes,runId?}`; each frontier entry is a candidate metric object with `id`, `accuracy`, `coverage`, `p95LatencyMs` and `costPerValid` in the run currency. When no admitted evidence exists, `available` is false and `reasonCodes` explains why. `POST /admin/evals` accepts `{stage:"L1"|"security"|"L2"|"L3"}`. L1 and application-security use key-free isolated runs; missing live calibration or reviewed cases returns 409 with a specific reason and does not invoke a paid model.

`GET /admin/rollout` returns `{policy,versions,availableStages,guardrails}`. `POST /admin/rollout/advance` accepts `{stage,expectedRevision}`. `POST /admin/rollout/rollback` accepts `{reason}` and returns the memory-applied epoch, blocked hashes and persistence state. The endpoint must not wait on a failed database before blocking a candidate.

`GET /admin/ab-metrics` returns `{status,canPromote,reasonCodes,arms,significance,provenance}`. A fresh installation has zero samples and canPromote=false. Insufficient data remains visible. `POST /admin/rollout/promote` accepts no client-supplied statistical report and recomputes persisted evidence on the server.

`GET /admin/flywheel` returns known signal/filter/hydration/outbox/annotation counts with a source label. Saved regression cases and committed repository assertions are distinct counters. `GET /admin/audit` lists authenticated policy and adoption changes.

## Browser expectations

Keep the existing main journey, mobile width and safe text rendering. A real default replay run can exercise diagnostics, feedback, export, L1/security reports and insufficient-evidence rollout locks. Live Go/native modes show their actual model, billing, isolation and telemetry state. No panel fills missing data with the design mockup's numbers.
