# Evaluation job driver

This reference is for backend developers wiring the administrative evaluation console. It describes the parent-owned driver in `app/server/evaluation-jobs.mjs` and its optional real-model adapter in `app/server/live-evaluation.mjs`.

## Interface

`createEvaluationJobs({dataDir,listCases,liveRunner})` returns `list()`, `start(stage)` and `close()`. `liveRunner` defaults to null. `listCases` is a trusted server callback that snapshots the persisted reviewed cases. It accepts an array or `{cases}`; the driver never takes a dataset URL or model credential from an HTTP request.

| Method | Result |
| --- | --- |
| `list()` | Persisted runs, current stage capabilities and the latest admitted live Pareto result as `{available,source,candidates,reasonCodes,runId?}` |
| `start("L1")` | Queued run; isolated core and current regression evaluation |
| `start("security")` | Queued run; the actual 50-case application security suite |
| `start("L2")` | Real paired evaluation when configured; otherwise 409 with the unmet admission reason |
| `start("L3")` | Three fresh trials per case and variant when configured; otherwise 409 |
| `close()` | Interrupt, settle cleanup, checkpoint and close the owned store |

`start` returns `{run,...run}` for callers that use either `response.run.id` or the top-level ID. The outer application enforces administrator authentication before invoking it. Explicit `evaluationJobs: null` disables the automatic driver in temporary applications and prevents recursion.

## Execution and evidence

L1 uses a fresh replay application and workspace per case. It runs the checked-in core cases and each current regression's exact `assertionSpec`. Calibration-targeted cases are excluded explicitly. There is no fallback to a paid model when the requested fixture is absent.

Input and artifact bytes are re-read and checked against their hashes. Required skill names, included/excluded text, status and timing assertions are actually evaluated. A changed saved assertion can therefore fail a run whose core cases still pass.

Runs expose `sampleCount`, `passed`, `failed`, source, dataset hash and per-case results. Counts are null before execution, then advance only as cases are evaluated. L1 uses `handwritten-protocol-fixture`; security uses `application-boundary-contract`. Both record zero model API calls. Neither measures model quality.

The security driver invokes the shared 50-case HTTP suite and verifies unchanged inputs/tasks. If that component is absent, the stage is unavailable with a reason; it never publishes a canned passing report.

## Persistence and bounds

The private `evaluation-jobs.sqlite` store retains job history. States are `queued`, `running`, `passed`, `failed` and `unconfirmed`. Only one job can run at a time. A second start receives 409 `EVALUATION_BUSY`.

Interrupted work becomes `unconfirmed`; restart does not silently rerun it. A live worker in another process is not overwritten during recovery. Successful records from the earlier `completed` spelling migrate to `passed`.

The local driver accepts at most 100 regression cases and 16 MiB of captured text/attachment payload per run, failing rather than silently truncating a dataset. Each case has a 15-second workflow bound; the whole job has a 90-second bound. Temporary apps and workspaces are removed after their evidence is checked.

## Live adapter

Construct `createLiveEvaluationRunner({config})` during trusted server bootstrap and inject the result as `liveRunner`. The adapter exposes synchronous `preflight(stage)` and asynchronous `execute(stage,{signal,expectedConfigDigest,onProgress})`. The jobs driver calls both automatically.

| Configuration field | Required evidence or value |
| --- | --- |
| `app` | `{baseUrl,slotPassword,resetSecret}` for the native application and fixed evaluation slots |
| `judge` | Binary-judge configuration: gateway, credential, model and bound revision policy |
| `rubricPath` | Local JSON rubric with `id`, `version` and `instruction` |
| `calibrationPath` | Real calibration artifact: at least 50 human-reviewed samples, both classes and verified judge receipts |
| `datasetPath` | Human-reviewed business cases with executable L1 assertions |
| `baselinePath` | `{variant,datasetSha256,report}` wrapping an actual prior `runEvaluation` receipt |
| `baselineVariant`, `candidateVariant` | Two distinct server-approved native variants |
| `timeoutMs`, `jobTimeoutMs` | Trial timeout, default 180 seconds; whole-job timeout, default one hour and capped at six hours |
| `judgePricing` | Optional complete `{currency,inputPerMillion,cachedInputPerMillion,outputPerMillion}` rates |
| `minAccuracy`, `maxAccuracyDrop`, `maxCostIncrease`, `minPassHatK` | Defaults: 0.9, 0.01, 0.1 and 0.9 |

Preflight reads bounded local files, checks provenance and freezes a configuration digest. It makes zero network calls. Missing calibration, baseline or reviewed dataset keeps the stage unavailable. Calibration-targeted cases and inputs appearing in the calibration manifest cannot serve as release cases. Changing artifacts between admission and execution stops the job before model spending.

The baseline report must bind its variant, normalized dataset, every task/session/trial ID, complete input hash and output hash. It must have valid live task-level usage and internally consistent counts/costs. Older receipts missing these fields require a new run; editing a summary is not an admission procedure.

Execution first checks the real native runtime and both variants, then runs baseline and candidate afresh. The prior baseline file only establishes admission; its outputs are never reused as the comparison. Each case is judged in both orders with exact quoted evidence and unique revision-bound request IDs. L2 uses one trial per arm. L3 uses three fresh resets, sessions and native executions per arm, combining L1 and calibrated semantic verdicts before calculating `passHatK`.

`qualityGate` reports semantic accuracy corrected by the admitted judge's TPR/TNR, joint validity and L3 stability. `releaseGate` also requires comparable economic cost and the regression/Pareto decision. A quality pass does not turn missing cost into a release pass. Native cost per valid result is the serving-efficiency metric; full evaluation cost separately includes both native arms and every judge request.

A live result exposes its frontier as `pareto:{available,source,candidates,reasonCodes}`. `candidates` is the canonical field. Each entry carries `id`, `accuracy`, `coverage`, `p95LatencyMs`, `costPerValid` and the run currency. The console reads `candidates` and also accepts the legacy `points` alias so previously persisted runs remain readable; new runs never emit `points`. `list()` adds the source run's `runId` to the latest admitted result.

Judge billing is read from the same real HTTP responses. Verified Go cash cost, list cost and allowance remain separate; unknown fixed-subscription allocation keeps economic cost unavailable. Missing judge pricing keeps full evaluation cost null. Judge calls are observed directly.

| Live run field | Meaning |
| --- | --- |
| `reports.baseline/candidate.nativeModelApiCalls` | Tap-observed native request attempts in each fresh arm |
| `nativeModelApiCalls` | Sum of both arms only when both reports have complete request counts |
| `knownPartialNativeModelApiCalls` | Sum of retained native attempt receipts while an arm or task remains incomplete |
| `modelApiCalls` | Complete native count plus directly observed `judgeApiCalls`; null when native count is unavailable |
| `nativeModelApiCallsReasonCodes`, `modelApiCallsReasonCodes` | Explain a missing arm, incomplete trial or missing request receipt |
| `latencySummary`, `tokenEfficiency` | Combined observed native TTFT/step percentiles, cache and reasoning ratios, and first request composition; see [evaluation artifacts](evaluation-artifacts.md#runtime-telemetry-fields) |

Running and failed jobs retain the metrics available from completed arms. Counts never use trial count as a proxy. The console's run detail shows the native API count and cache hit rate, or their unavailable state.

Existing annotations do not replace real calibration or a live baseline. Image cases can run through the native L1/repetition harness, with exact binary upload and immutable input checks. The current text-only judge cannot inspect images, so L2/L3 image semantic admission returns `IMAGE_JUDGE_CAPABILITY_REQUIRED`. An attachment hash is integrity evidence, not visual understanding. Real image gold and multimodal judge calibration remain outstanding.

Adapter input artifacts are capped at 32 MiB each and 100 business cases. All live progress and terminal failures are persisted. A failed judge request leaves its actual partial native reports and observed judge-call count visible instead of copying a prior green result.

## Offline admission check

`npm run eval:preflight` loads the protected local `.env` when present and runs the same artifact validators as the console. It writes `artifacts/evaluation-preflight.json`; `--report` selects another local report. Exit 0 means both L2 and L3 pass local artifact/configuration admission. Exit 1 reports the first unmet prerequisite for each stage. Fill that prerequisite and rerun the check.

The command uses the shared bootstrap configuration in `app/server/live-evaluation-config.mjs`. `APP_EVAL_PASSWORD` takes precedence over the CLI alias `EVAL_SLOT_PASSWORD`. Default stable/candidate names come from the checked-in catalogue. No native runtime, login, model request, or catalogue HTTP lookup runs. Set the judge model revision explicitly. For a Go sidecar, also set `EVAL_JUDGE_REVISION_POLICY=catalog-attested` and `EVAL_JUDGE_CATALOG_BASE_URL` to the trusted sidecar URL; native bootstrap can resolve these from already verified catalogue metadata, while this offline command cannot.

The report contains admission reasons and digests, without credentials, artifact paths, or reviewed content. A local admission pass does not establish runtime health, successful live quality, reviewer authenticity, economic cost, or production readiness. The subsequent live job revalidates artifacts and obtains fresh runtime and judge receipts.
