# Evaluation job driver

Wire the parent-owned driver in `app/server/evaluation-jobs.mjs` and its optional live-model adapter in `app/server/live-evaluation.mjs` when connecting the administrative evaluation console. Both components execute L1 replay, application-security, and optional L2/L3 live jobs, persist history in `eval-trace.sqlite`, and return verified evidence and gate verdicts.

## Wire the driver

Call `createEvaluationJobs({dataDir,listCases,liveRunner})` to obtain `list()`, `start(stage)` and `close()`. `liveRunner` defaults to `null`. The application passes its shared SQLite connection, while standalone callers can omit it and reuse the same `eval-trace.sqlite` path.

`listCases` is a trusted server callback that returns a snapshot of persisted reviewed cases as an array or `{cases}`. The default application passes the authenticated administrator ID to both `listCases` and `caseRevision`. The latter reads only the identifiers and hashes needed to verify the selection. The driver never reads an owner, dataset URL or model credential from a job request body.

| Method | Result |
| --- | --- |
| `list()` | Persisted runs, current stage capabilities and the latest admitted live Pareto result as `{available,source,candidates,reasonCodes,runId?}` |
| `start("L1")` | Queued run; isolated core and current regression evaluation |
| `start("security")` | Queued run; the actual 50-case application security suite |
| `start("L2")` | Real paired evaluation when configured; otherwise 409 with the unmet admission reason |
| `start("L3")` | Three fresh trials per case and variant when configured; otherwise 409 |
| `close()` | Interrupt, settle cleanup, checkpoint and close the owned store |

`start` returns `{run,...run}` so callers can read either `response.run.id` or the top-level ID. Enforce administrator authentication in the outer application before invoking `start`. Passing explicit `evaluationJobs: null` disables the automatic driver in temporary applications and prevents recursion.

## Local stages and evidence

Both local stages record zero model API calls and measure deterministic contracts instead of model quality.

| Stage | Source label | Execution | Missing component behavior |
| --- | --- | --- | --- |
| L1 | `handwritten-protocol-fixture` | Fresh replay app and workspace per case | No fallback to a paid model when the fixture is absent |
| Security | `application-boundary-contract` | Shared 50-case HTTP suite on a temporary task, independent of any example pack or model | Reports stage unavailable with a reason and never publishes a canned pass |

For a custom agent, set `l1Suite` in its `catalogue.json` to a JSON file inside the pack. Supply an array of cases with `id`, `prompt` and `l1Assertions`. Include attachments inline. The selected version must have matching replay recordings. The server also includes reviewed regression cases belonging to this agent. Without a suite or reviewed cases, the server reports `EVALUATION_CORE_EMPTY`.

L1 identifies the evaluated agent, version and configuration. Changing a saved assertion or the suite invalidates old release evidence. The bundled replay and its document mutation tests carry the `bundled-example` scope. Only matching `agent-pack` L1 evidence can qualify a release.

The default driver keeps the core suite and existing reviewed cases. It also checks the latest frozen version published by the administrator for each [reviewed regression set](evaluation-api.md#review-and-calibrate). Only regression rows bound to a verified correction, two matching failure decisions and the authorized application qualify. The undo periods must have ended before publication. A draft, disputed review, calibration row or unrelated dataset cannot add a required case. Only the bundled example can include an administrator’s own unscoped HTTP examples.

`regressionVersions` lists the selected snapshot IDs, content hashes and required counts. Each frozen case in `details` links to its `versionId` and `itemId`. A new selected version invalidates an earlier receipt even when its content is unchanged. Check `current` against the active configuration. A version change during execution fails that job. Application-wide release checks require the full applicable revision.

Each reviewed case runs its saved assertions. The driver re-reads input and artifact bytes against their hashes and evaluates required skill names, included/excluded text, status and timing assertions. A changed saved assertion can fail a run even when the core cases still pass.

Compare `planned` with `sampleCount` for progress and use `evaluatedCaseCount` and `blockedCaseCount` to check coverage. A missing recording or an incomplete frozen input appears as a blocked case and prevents a passing L1 result. The receipt retains `passed`, `failed`, source, dataset hash and per-case results.

## Job state and bounds

The `evaluation_jobs` table in `eval-trace.sqlite` stores job history across states `queued`, `running`, `passed`, `failed` and `unconfirmed`. Only one job executes at a time, and a second `start` call receives `409` `EVALUATION_BUSY`.

During recovery, interrupted work becomes `unconfirmed` without silently rerunning. A live worker in another process is never overwritten. Successful records from the earlier `completed` spelling migrate to `passed`.

| Scope | Bound | Exceeded behavior |
| --- | --- | --- |
| Local regression cases | 100 cases per run | Fails without silently truncating the dataset |
| Local captured text/attachment payload | 16 MiB per run | Fails without silently truncating the dataset |
| Per-case workflow | 15 seconds | Stops the case execution |
| Whole local job | 90 seconds | Stops the job execution |
| Live adapter input artifacts | 32 MiB each | Fails admission |
| Live adapter business cases | 100 cases | Fails admission |

Temporary apps and workspaces are deleted after their evidence checks finish.

## Wire the live adapter

Build `createLiveEvaluationRunner({config})` during trusted server bootstrap and inject it as `liveRunner`. The adapter exposes synchronous `preflight(stage)` and asynchronous `execute(stage,{signal,expectedConfigDigest,onProgress})`. The jobs driver calls both automatically.

| Configuration field | Required evidence or value |
| --- | --- |
| `app` | `{baseUrl,adminPassword}` for the native application and ephemeral trial accounts |
| `judge` | Binary-judge configuration: gateway, credential, model and bound revision policy |
| `rubricPath` | Local JSON rubric with `id`, `version` and `instruction` |
| `calibrationPath` | Real calibration artifact: at least 50 human-reviewed samples, both classes and verified judge receipts |
| `datasetPath` | Human-reviewed business cases with executable L1 assertions |
| `baselinePath` | `{variant,datasetSha256,report}` wrapping an actual prior `runEvaluation` receipt |
| `baselineVariant`, `candidateVariant` | Two distinct server-approved native variants |
| `timeoutMs`, `jobTimeoutMs` | Trial timeout, default 180 seconds; whole-job timeout, default one hour and capped at six hours |
| `judgePricing` | Optional complete `{currency,inputPerMillion,cachedInputPerMillion,outputPerMillion}` rates |
| `minAccuracy`, `maxAccuracyDrop`, `maxCostIncrease`, `minPassHatK` | Defaults: 0.9, 0.01, 0.1 and 0.9 |

### Admission and preflight

Preflight reads bounded local files, checks provenance and freezes a configuration digest with zero network calls. Missing calibration, baseline or reviewed dataset keeps the stage unavailable. Calibration-targeted cases and inputs listed in the calibration manifest cannot serve as release cases. Artifact changes between admission and execution halt the job before model spending.

A baseline report must bind its variant, normalized dataset, every task/session/trial ID, complete input hash and output hash. It also requires valid live task-level usage and internally consistent counts and costs. Older receipts missing these fields require a new run, and editing a summary never qualifies as an admission procedure.

Existing annotations never replace real calibration or a live baseline. L2/L3 admission requires reviewed text cases, a calibrated judge and bound live baseline evidence.

### Execution, gates and frontier

Execution verifies the real native runtime and both variants first, then runs baseline and candidate afresh. The prior baseline file only establishes admission, and its outputs are never reused as the comparison. Each case is judged in both orders with exact quoted evidence and unique revision-bound request IDs.

For rollout, the server checks `reports.baseline` and `reports.candidate` against both the rollout policy and the loaded catalogue. Each arm records the pack's `agentHash` and the generator's `selectedModel` from the task turns returned by the native runtime. Every trial must agree with its arm, and each arm must use the same generator across L2 and L3. The model ID identifies the runtime selection. The judge's revision evidence is separate.

If either pack changes under the same version name, rerun **both L2 and L3**. A prior baseline that specifies a different build or generator also needs refreshing. Historical reports without runtime bindings remain readable but cannot authorize rollout, even when the job's quality and cost checks passed.

- L2 runs one trial per arm.
- L3 uses the [configured trial count](env-and-config.md) for each arm. Each trial gets a fresh account, workspace, session and native execution. The gate combines L1 with calibrated semantic verdicts before calculating `passHatK`.
- `qualityGate` reports semantic accuracy corrected by the admitted judge's TPR/TNR, joint validity and L3 stability.
- `releaseGate` additionally requires comparable economic cost and the regression/Pareto decision. A quality pass never turns missing cost into a release pass.
- Native cost per valid result tracks serving efficiency. Full evaluation cost separately includes both native arms and every judge request.

A live result exposes its frontier as `pareto:{available,source,candidates,reasonCodes}`. `candidates` is the canonical field, and each entry holds `id`, `accuracy`, `coverage`, `p95LatencyMs`, `costPerValid` and the run currency. The console reads `candidates` and still accepts the legacy `points` alias for previously persisted runs. New runs never emit `points`. `list()` attaches the source run's `runId` to the latest admitted result.

Judge billing is read from real HTTP responses. Missing judge pricing leaves full evaluation cost `null`, and judge calls are observed directly.

| Live run field | Meaning |
| --- | --- |
| `reports.baseline/candidate.nativeModelApiCalls` | Tap-observed native request attempts in each fresh arm |
| `nativeModelApiCalls` | Sum of both arms only when both reports have complete request counts |
| `knownPartialNativeModelApiCalls` | Sum of retained native attempt receipts while an arm or task remains incomplete |
| `modelApiCalls` | Complete native count plus directly observed `judgeApiCalls`; null when native count is unavailable |
| `nativeModelApiCallsReasonCodes`, `modelApiCallsReasonCodes` | Explain a missing arm, incomplete trial or missing request receipt |
| `latencySummary`, `tokenEfficiency` | Combined observed native TTFT/step percentiles, cache and reasoning ratios, and first request composition; see [evaluation artifacts](evaluation-artifacts.md#runtime-telemetry-fields) |

### Partial results and failure retention

Running and failed jobs keep the metrics available from completed arms, and counts never use trial count as a proxy. Run detail in the console shows the native API count and cache hit rate, or their unavailable state. All live progress and terminal failures are persisted. A failed judge request leaves its partial native reports and observed judge-call count visible without copying a prior green result.

## Run the offline admission check

Run `npm run eval:preflight` to load the protected local `.env` when present and execute the same artifact validators used by the console. By default it writes `artifacts/evaluation-preflight.json`, and `--report` selects a different local path.

| Exit code | Meaning | Next action |
| --- | --- | --- |
| `0` | Both L2 and L3 pass local artifact and configuration admission | Proceed to a live run when ready |
| `1` | One or more prerequisites remain unmet for a stage | Fill the first reported prerequisite and rerun |

The command reads shared bootstrap configuration from `app/server/live-evaluation-config.mjs`. `APP_ADMIN_PASSWORD` supplies remote administrator login, while loopback defaults to `local-demo`. Default stable and candidate names come from the checked-in catalogue. No native runtime, login or model request runs. Set an explicit judge revision when the gateway supplies one, otherwise `declared-model` records the configured model ID.

> [!IMPORTANT]
> The preflight report stores only admission reasons and digests, with zero credentials, artifact paths or reviewed content. Passing locally does not establish runtime health, live quality, reviewer authenticity, economic cost or production readiness. The subsequent live job revalidates artifacts and obtains fresh runtime and judge receipts.

For a shared application, each administrator runs their own frozen regression sets. Release checks require every applicable owner's latest check to pass against the current build and snapshot. Freezing a replacement invalidates that owner's receipt. The release summary counts executions, including repeated core cases, without disclosing individual runs or answers. A missing, failed or outdated check blocks release.
