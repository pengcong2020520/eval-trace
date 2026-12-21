# Evaluation artifacts

This reference defines the dataset, assertion, failure receipt, telemetry, calibration, candidate, and trial-account contracts emitted by Eval Trace evaluation runners. Use it when preparing datasets, inspecting incomplete bills, or verifying release evidence connected to [evaluation jobs](evaluation-jobs.md).

## Sources

| Source | Meaning | Live release admission |
| --- | --- | --- |
| `fixture` | Protocol or arithmetic example | Denied |
| `application-boundary-contract` | Actual local HTTP denial tests | Does not measure a model |
| `live-model` | Native trials or configured judge requests | Requires complete provenance |
| `external-agent` | BYO-Agent webhook or CLI receipts | L1 only unless separately admitted |

## Dataset

`app/eval/dataset.mjs` accepts an array or a `{cases}` export. Each case defines `id`, `prompt`, `revision`, `attachments`, and `l1Assertions`. An application annotation can instead supply `input: {text, revision, attachments}` and `assertionSpec`.

### Slice metadata and validation

Cases may declare optional slice metadata to group evaluations by difficulty or intent. Invalid slice metadata is rejected with `EVAL_DATASET_SLICE_INVALID`.

| Field | Accepted values and limits |
| --- | --- |
| `tier` | `simple`, `medium`, or `complex` |
| `tags` | Up to 20 unique trimmed non-empty strings without newlines, each up to 64 characters |
| `caseType` | `requirement_acceptance` or `redline` |

### Attachments and hash bindings

Attachments follow the application upload contract at `inputs/uploads/<filename>` and permit text extensions `md`, `txt`, `json`, and `csv`. Chinese filenames are allowed, while traversal, backslashes, NUL, and colons are rejected. At most four text attachments are accepted per task, each bounded to 256 KiB. Each attachment carries a safe `inputs/uploads/` path, full text (`content`), and its byte SHA-256.

Runner reports bind `variant`, normalized `datasetSha256`, `inputBindingSha256` for prompt, revision, and attachments, and `outputSha256` for each trial. Upload receipts and final immutable input bytes must match.

Assertions follow the exact contract in `app/eval/l1-assertions.mjs` (re-exported by `app/scripts/offline-eval.mjs`), covering status, explicit skill name, output count, literal `mustInclude`/`mustExclude`, an optional net execution limit, and optional deterministic `checks[]` rules from `app/eval/doc-checks.mjs`. Unknown, malformed, and empty rules are rejected.

### Agent assertions

| Field | Observation |
| --- | --- |
| `jsonSchema` | Check a JSON output or parsed response using a bounded, self-contained Ajv schema. External references, asynchronous rules and pattern properties are disabled. |
| `regexMatch`, `regexNotMatch` | Use one pattern or up to eight, each up to 192 characters. Matching has an execution limit. Backreferences, lookarounds and quantified groups are disabled. |
| `toolContract` | Set `requiredTools`, `forbiddenTools`, `maxToolCalls` and a `toolArgsSchema` map keyed by tool name. Required calls must succeed. |
| `budgetLimits` | Set `maxTtftMs`, `maxTotalTokens` or `maxCost`. Missing timing or pricing fails the corresponding assertion. |

### Deterministic document checks (`checks[]`)

`app/eval/doc-checks.mjs` provides zero-dependency deterministic checks for document-producing agents such as `doc-architect`.

| Check type | Purpose | Key options |
| --- | --- | --- |
| `regexInclude` | Match flexible required patterns (for example `1,?000`) | `pattern` or `patterns`, `mode` (`all` \| `any`), `flags` (`imsu`), `target` (`document` \| `all`) |
| `regexExclude` | Reject forbidden patterns or redline regressions | `pattern` or `patterns`, `flags` (`imsu`), `target` (`document` \| `all`) |
| `lengthRange` | Bound effective mixed Chinese/English character count after stripping Markdown syntax, code fence lines, link URLs and whitespace | `min`, `max`, `target` |
| `headings` | Enforce heading count and required section regexes outside fenced code blocks | `minCount`, `maxCount`, `requiredPatterns`, `flags`, `target` |
| `urlsFromInputs` | Require every external `http(s)://` URL in output to appear in input attachments (handles CJK punctuation adjacent to URLs and Markdown links) | `allowedUrls`, `includePrompt`, `requireDocument`, `target` |
| `markdownStructure` | Verify Markdown structural invariants | `requireHeadingStart`, `requireH1Start`, `requireClosedCodeFences`, `forbidEmptyHeadings`, `requireNonEmptySections`, `target` |

`evaluateL1Assertions` preserves backward compatibility with legacy assertions and returns a per-check breakdown `checks: [{id, type, label, pass, reason}]` alongside `pass` and `failures`. Failed checks also append human-readable entries to `failures`.

Live business cases require `source: "human-reviewed"` and `review: {source: "human-review", reviewerId, reviewedAt}`. Live redteam templates use `generated-redteam` solely in the dedicated security runner and require readonly hash and forbidden-tool assertions.

## Meta-evaluation

`app/eval/meta-eval.mjs` (invoked by `app/scripts/eval-meta.mjs`) runs a zero-key mutation self-check over handwritten protocol fixtures (`source: "handwritten-protocol-fixture"`, `modelApiCalls: 0`). It verifies that 100% of unmutated baseline documents pass and 100% of deterministic mutations fail on their expected check ID and check type.

Covered deterministic mutations span length underflow and overflow, missing required sections, headings hidden in a code fence, fabricated URLs (including CJK-adjacent URLs), missing required facts, forbidden redline phrases, missing heading starts, unclosed code fences, and empty sections.

> [!NOTE]
> Passing meta-evaluation validates the rule engine itself and does not measure live model quality.

## Failure receipts

Every dispatched trial retains its `taskId`, available `threadId`, `inputSha256`, and `inputBindingSha256`, including timeout and cancellation paths. `failureCode` identifies the primary cause, while `accountingFailures` records separate cost problems so server task errors such as `NATIVE_TURN_TIMEOUT` or `PROVIDER_CONTRACT_INVALID` remain visible when billing is also missing. Raw provider error messages and rejected output are not copied into cleanup receipts.

| Field | Contract behavior |
| --- | --- |
| `usage` | Validated complete task bill. |
| `observedUsage` | Lower bound from recorded turns when the task bill is incomplete. Sets `accountingComplete: false` so token counts and any priced amount describe observed work only. Only task-matching turns and supported usage provenance contribute. Unknown pricing leaves the observed amount null, and a timed-out task's already billed outline cannot establish the final step's cost. |
| `totalCost`, `costPerValid` | Remain null while any task bill is incomplete. |
| `knownPartialCost`, `knownPartialCurrency` | Preserve a comparable observed lower bound across incomplete bills. |
| `missingCostTrials` | Counts incomplete task bills. |

Partial receipts cannot satisfy `liveEvidenceComplete` or a release baseline. External-agent usage is optional for L1, and missing cost leaves its four-dimension comparison unavailable.

## Runtime telemetry fields

The native provider adds `generationCount` and `telemetry.requests` to each step's `usage` or failed step's `observedUsage`. The runner accepts only nonnegative counts matched to the number of request receipts, fixed status/category labels, and numeric composition sizes. A task trial combines its steps into `usage.generationCount`, `usage.cachedInputTokens`, `usage.reasoningTokens`, and `usage.telemetry.requests`, while `stepElapsedMs` lists observed application turn durations. An incomplete task keeps these in `observedUsage` as a lower bound and cannot produce a complete bill.

| Report field | Calculation and unavailable behavior |
| --- | --- |
| `nativeModelApiCalls` | Sum of Tap request attempts only when every trial has a complete count receipt; otherwise null |
| `modelApiCalls` | Equal to native count in the L1 runner; later live jobs add observed judge calls |
| `knownPartialNativeModelApiCalls` | Sum of retained count receipts, including failed attempts; null when none were retained |
| `nativeModelApiCallsReasonCodes` | Empty when complete; `NATIVE_MODEL_API_CALLS_PARTIAL` for incomplete trials or `NATIVE_MODEL_API_CALLS_UNAVAILABLE` for missing receipts |
| `latencySummary.ttftMs.p50/p95` | Nearest-rank percentiles of requests with an output-text delta; null when no TTFT was observed |
| `latencySummary.stepExecutionMs.p50/p95/p99` | Nearest-rank percentiles of observed single-turn `elapsedMs`; null when no turn duration was retained |
| `latencySummary.observedTtftCount/observedStepCount` | Sample counts for those percentiles; `reasonCodes` names absent samples |
| `tokenEfficiency.cacheHitRate` | `sum(cachedInputTokens) / sum(inputTokens)` across complete trials; null for incomplete subsets or zero input |
| `tokenEfficiency.reasoningShare` | `sum(reasoningTokens) / sum(outputTokens)` across complete trials; null for incomplete subsets or zero output |
| `tokenEfficiency.firstRequestComposition` | Size/count categories from the first retained request; null when no valid request receipt exists |

`tokenEfficiency.reasonCodes` distinguishes unavailable cache, reasoning, and composition evidence. Composition holds only numeric `{characters,items}` entries for instructions, tools, and input categories. No request, prompt, credential, or tool output body is copied into telemetry. Protocol fixtures exercise this schema without representing live latency or cache samples.

The live security report adds `failureSummary` containing sorted `primaryCodes`, separate `accountingCodes`, and per-attack `categories` with sample, pass, and fail counts. Each failed trial contributes one primary cause. Full per-trial assertions remain authoritative, and summaries do not change the exit status.

## Calibration records

| Field | Required evidence |
| --- | --- |
| `id`, `input`, `candidateOutput` | Unique input/output pair |
| `humanPass` | Boolean human verdict |
| `review` | Source, reviewer identity and timestamp |
| `judgment.source` | `live-model` for admission |
| `judgment.pass`, `agreement` | Boolean verdict; both orders agree |
| `judgment.rubricId`, `judgeFingerprint` | Exact rubric, prompt version, model and revision |
| `inputSha256`, `candidateSha256` | Match actual strings |
| `requestIds` | Two distinct receipts, not reused across examples |
| `judgments` | Both orders, with exact candidate quotes |
| `revisionEvidence` | Response revisions or an explicitly declared model ID |

The artifact includes a confusion matrix, rates, a review manifest, the records hash, and an artifact hash. The manifest's verdicts must reproduce the matrix. The admitted rubric contains at least 50 examples, at least 20 in each class, sensitivity ≥0.90, and specificity ≥0.90.

`revisionPolicy` forms part of the judge fingerprint. `response-revision` evidence records both request IDs and their echoed revision. `declared-model` records the configured model ID and the response model as a declaration without fingerprinting model weights. Use `response-revision` when the gateway supplies an immutable revision.

## Candidates

| Field | Type / constraint |
| --- | --- |
| `id`, `source` | Unique ID; fixture, live-model or external-agent |
| `sampleCount` | Positive integer |
| `accuracy`, `coverage` | Finite numbers in [0,1] |
| `p95LatencyMs` | Nonnegative finite number |
| `costPerValid`, `currency` | Nonnegative finite cost; ISO-style three-letter code |
| `calibrationFingerprint` | Required live calibration artifact SHA-256 |

Candidates must share a source and currency. Live comparisons validate the supplied calibration artifact and require both candidates to bind its hash. Pareto comparisons prefer higher accuracy/coverage and lower latency/cost. A missing baseline prevents a regression decision.

## Trial accounts and usage

Native usage includes `inputTokens`, `outputTokens`, `estimatedCost`, `currency`, `source: "live-model"`, `priced: true`, and the trusted `variant`. Pricing provenance is `configured-model-rates`. Unknown pricing is represented as null and invalidates priced live evaluation.

The HTTP runner isolates every trial inside a single-use account and workspace.

1. Confirm the server advertises `isolatedTrials`. Evaluation fails closed if it is missing.
2. Use an administrator token to create a fresh trial account and workspace through `POST /admin/eval-trials`.
3. Sign in as that account, perform one trial, and check input and output hashes.
4. Remove the account with `DELETE /admin/eval-trials/:username`.

Each trial account serves a single trial and cannot be reused. `x-eval-agent-variant` can select a trusted version only for a trial account.

`executionTimeoutMs` records the chosen whole-trial budget, including setup, workflow steps, and evidence checks. The default is 180000 ms, with explicit values from 1000 through 600000 ms. The native runtime's timeout per step is configured separately.
