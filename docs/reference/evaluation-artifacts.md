# Evaluation artifacts

## Sources

| Source | Meaning | Live release admission |
| --- | --- | --- |
| `fixture` | Protocol or arithmetic example | Denied |
| `application-boundary-contract` | Actual local HTTP denial tests | Does not measure a model |
| `live-model` | Native trials or configured judge requests | Requires complete provenance |
| `live-dspy` | Real compilation and holdout | Requires admitted judge |

## Dataset

`app/eval/dataset.mjs` accepts an array or a `{cases}` export. A case has `id`, `prompt`, `revision`, `attachments` and `l1Assertions`. An application annotation can instead supply `input: {text, revision, attachments}` and `assertionSpec`. Cases may also declare optional slice metadata: `tier` (`simple`, `medium`, or `complex`), `tags` (up to 20 unique trimmed non-empty strings without newlines, each up to 64 characters), and `caseType` (`requirement_acceptance` or `redline`). Invalid slice metadata is rejected with `EVAL_DATASET_SLICE_INVALID`.

Attachments use the application's upload contract: `inputs/uploads/<filename>` with text extensions `md`, `txt`, `json`, `csv`, or image extensions `png`, `jpg`, `jpeg`, `gif`, `webp`. Chinese filenames are allowed; traversal, backslashes, NUL and colons are rejected. Text has `content` and its byte SHA-256. Images have `kind: "image"`, exact `mime`, canonical `base64Content` and the decoded bytes' `sha256`. At most four attachments are accepted, with text bounded to 256 KiB and each image to 5 MiB. Image structure, MIME and hash checks reuse `normalizeAttachments`.

Runner reports bind `variant`, normalized `datasetSha256`, `inputBindingSha256` for prompt/revision/attachments and `outputSha256` for each trial. Upload receipts and final immutable input bytes must match. A native image trial does not by itself establish semantic judge quality; the current live job adapter blocks image semantics until a calibrated multimodal judge is available. See [evaluation jobs](evaluation-jobs.md).

Each attachment has a safe `inputs/uploads/` path, full text and its SHA-256. Assertions use the exact contract in `app/eval/l1-assertions.mjs` (re-exported by `app/scripts/offline-eval.mjs`): status, explicit skill name, output count, literal `mustInclude`/`mustExclude`, optional net execution limit, and optional deterministic `checks[]` rules from `app/eval/doc-checks.mjs`. Unknown, malformed, or empty rules are rejected.

### Deterministic document checks (`checks[]`)

`app/eval/doc-checks.mjs` provides zero-dependency deterministic checks for document-producing agents such as `doc-architect`:

| Check type | Purpose | Key options |
| --- | --- | --- |
| `regexInclude` | Match flexible required patterns (for example `1,?000`) | `pattern` or `patterns`, `mode` (`all` \| `any`), `flags` (`imsu`), `target` (`document` \| `all`) |
| `regexExclude` | Reject forbidden patterns or redline regressions | `pattern` or `patterns`, `flags` (`imsu`), `target` (`document` \| `all`) |
| `lengthRange` | Bound effective mixed Chinese/English character count after stripping Markdown syntax, code fence lines, link URLs and whitespace | `min`, `max`, `target` |
| `headings` | Enforce heading count and required section regexes outside fenced code blocks | `minCount`, `maxCount`, `requiredPatterns`, `flags`, `target` |
| `urlsFromInputs` | Require every external `http(s)://` URL in output to appear in input attachments (handles CJK punctuation adjacent to URLs and Markdown links) | `allowedUrls`, `includePrompt`, `requireDocument`, `target` |
| `markdownStructure` | Verify Markdown structural invariants | `requireHeadingStart`, `requireH1Start`, `requireClosedCodeFences`, `forbidEmptyHeadings`, `requireNonEmptySections`, `target` |

`evaluateL1Assertions` preserves backward compatibility with legacy assertions and returns a per-check breakdown `checks: [{id, type, label, pass, reason}]` alongside `pass` and `failures`. Failed checks also append human-readable entries to `failures`.

Live business cases require `source: "human-reviewed"` and `review: {source: "human-review", reviewerId, reviewedAt}`. Live redteam templates use `generated-redteam` only in the dedicated security runner; they require readonly hash and forbidden-tool assertions.

## Meta-evaluation

`app/eval/meta-eval.mjs` (invoked by `app/scripts/eval-meta.mjs`) runs a zero-key mutation self-check over handwritten protocol fixtures (`source: "handwritten-protocol-fixture"`, `modelApiCalls: 0`). It verifies that 100% of unmutated baseline documents pass and 100% of deterministic mutations (length underflow/overflow, missing required section, heading hidden in a code fence, fabricated URLs including CJK-adjacent URLs, missing required facts, forbidden redline phrases, missing heading start, unclosed code fences, and empty sections) fail on their expected check ID and check type. Passing meta-evaluation validates the rule engine itself and does not measure live model quality.

## Failure receipts

Every dispatched trial retains its `taskId`, available `threadId`, `inputSha256` and `inputBindingSha256`, including timeout and cancellation paths. `failureCode` identifies the primary cause. A server task error such as `NATIVE_TURN_TIMEOUT` or `PROVIDER_CONTRACT_INVALID` remains visible when billing is also missing; `accountingFailures` records the separate cost problem. Raw provider error messages and rejected output are not copied into cleanup receipts.

`usage` contains a validated complete task bill. `observedUsage` is a lower bound from recorded turns when the task bill is incomplete. It has `accountingComplete: false`; its token counts and any priced amount describe only observed work. A timed-out task's already billed outline cannot establish the final step's cost. Unknown pricing leaves the observed amount null. Only task-matching turns and supported usage provenance contribute.

`totalCost` and `costPerValid` remain null while any task bill is incomplete. `knownPartialCost` and `knownPartialCurrency` preserve a comparable observed lower bound, while `missingCostTrials` counts incomplete task bills. Partial receipts cannot satisfy `liveEvidenceComplete` or a release baseline. Cleanup reads and cancellation retain the original lease and task identity.

## Runtime telemetry fields

The native provider adds `generationCount` and `telemetry.requests` to each step's `usage` or failed step's `observedUsage`. The runner accepts only nonnegative counts matched to the number of request receipts, fixed status/category labels and numeric composition sizes. A task trial combines its steps into `usage.generationCount`, `usage.cachedInputTokens`, `usage.reasoningTokens` and `usage.telemetry.requests`; `stepElapsedMs` lists observed application turn durations. An incomplete task keeps these in `observedUsage` as a lower bound and cannot produce a complete bill.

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

`tokenEfficiency.reasonCodes` distinguishes unavailable cache, reasoning and composition evidence. Composition has only numeric `{characters,items}` entries for instructions, tools and input categories. No request, prompt, credential or tool output body is copied into telemetry. Protocol fixtures exercise this schema but are not live latency or cache samples.

The live security report adds `failureSummary`: sorted `primaryCodes`, separate `accountingCodes` and per-attack `categories` with sample/pass/fail counts. Each failed trial contributes one primary cause. The full per-trial assertions remain authoritative, and summaries do not change the exit status.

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
| `revisionEvidence` | Response revisions, or fresh catalog snapshots |

The artifact includes a confusion matrix, rates, a review manifest, the records hash and an artifact hash. The manifest's verdicts must reproduce the matrix. The admitted rubric has at least 50 examples, at least 20 in each class, sensitivity ≥0.90 and specificity ≥0.90.

`revisionPolicy` is part of the judge fingerprint. `response-revision` evidence records both request IDs and their echoed revision. `catalog-attested` evidence records URL, transport and before/after `{entry,digest,fetchedAt}` snapshots. Only `id`, `canonical_id`, `release_date` and `last_updated` enter the catalog digest. The calibration binds one digest across every example, and release evaluation rechecks it. Catalog evidence is not a weights fingerprint or an echoed response revision.

## Candidates

| Field | Type / constraint |
| --- | --- |
| `id`, `source` | Unique ID; fixture or live-model |
| `sampleCount` | Positive integer |
| `accuracy`, `coverage` | Finite numbers in [0,1] |
| `p95LatencyMs` | Nonnegative finite number |
| `costPerValid`, `currency` | Nonnegative finite cost; ISO-style three-letter code |
| `calibrationFingerprint` | Required live calibration artifact SHA-256 |

Candidates must share a source and currency. Live comparisons validate the supplied calibration artifact and require both candidates to bind its hash. Pareto comparisons prefer higher accuracy/coverage and lower latency/cost. A missing baseline prevents a regression decision.

## Trial usage and leases

Native usage includes `inputTokens`, `outputTokens`, `estimatedCost`, `currency`, `source: "live-model"`, `priced: true` and the trusted `variant`. Supported pricing provenance is `configured-model-rates` or validated `provider-reported-go`. Unknown pricing is represented as null and invalidates priced evaluation.

Go cash evidence must be USD and include matching `billedCashCostUsd`, finite `listCostUsd` and provider-defined allowance metadata. Reported cash can be zero. It is not a complete invoice or a fixed-subscription allocation. `economicCost` and `roiCostAvailable` remain unavailable when allocation is unknown or the denominator is zero; the report preserves the cash/list/allowance fields separately.

The HTTP runner uses `POST /eval/lease {leaseId,ttlMs}`, renews the same lease every 60 seconds and calls `DELETE /eval/lease` when idle. TTL is bounded to 300 seconds; a longer whole-trial budget is maintained through renewal rather than a longer lease. Lease/reset requests use the authenticated fixed-slot account, `x-eval-reset-secret` and `x-eval-lease-id`. Live mutation requests retain both headers and `x-eval-agent-variant`. The server must advertise `evalLease` and `evalReset` capabilities.

Wrong lease identity, expired renewal evidence, a conflict or failed renewal transport aborts the trial with `EVAL_LEASE_LOST`. Cleanup stops future renewal ticks, aborts and settles a renewal already in flight, then releases the original lease. It never claims a replacement lease or removes another evaluator's lease.

`executionTimeoutMs` records the chosen whole-trial budget, including setup, outline, confirmation/final execution and evidence checks. The default remains 180000 ms, with explicit values from 1000 through 600000 ms. `leaseHeartbeatMs` and `leaseTtlMs` record the live lease policy; both are null for fixtures. The native runtime's timeout per step is configured separately.

The process-local slot pool is a scheduling aid. The server lease establishes exclusion across separate evaluator processes. No live gate runs against a server that lacks that capability.
