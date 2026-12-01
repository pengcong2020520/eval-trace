# Evaluation artifacts

## Sources

| Source | Meaning | Live release admission |
| --- | --- | --- |
| `fixture` | Protocol or arithmetic example | Denied |
| `application-boundary-contract` | Actual local HTTP denial tests | Does not measure a model |
| `live-model` | Native trials or configured judge requests | Requires complete provenance |
| `live-dspy` | Real compilation and holdout | Requires admitted judge |

## Dataset

`app/eval/dataset.mjs` accepts an array or a `{cases}` export. A case has `id`, `prompt`, `revision`, `attachments` and `l1Assertions`. An application annotation can instead supply `input: {text, revision, attachments}` and `assertionSpec`.

Each attachment has a safe `inputs/uploads/` path, full text and its SHA-256. Assertions use the exact contract in `app/scripts/offline-eval.mjs`: status, explicit skill name, output count, included/excluded text and optional net execution limit. Unknown or empty rules are rejected.

Live business cases require `source: "human-reviewed"` and `review: {source: "human-review", reviewerId, reviewedAt}`. Live redteam templates use `generated-redteam` only in the dedicated security runner; they require readonly hash and forbidden-tool assertions.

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

The artifact includes a confusion matrix, rates, a review manifest, the records hash and an artifact hash. The manifest's verdicts must reproduce the matrix. The admitted rubric has at least 50 examples, at least 20 in each class, sensitivity ≥0.90 and specificity ≥0.90.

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

Native usage includes `inputTokens`, `outputTokens`, `estimatedCost`, `currency`, `source: "live-model"`, `pricingSource: "configured-model-rates"` and the trusted `variant`. Unknown pricing is represented as null and invalidates priced evaluation.

The HTTP runner uses `POST /eval/lease {leaseId,ttlMs}`, renews that lease and calls `DELETE /eval/lease` when idle. Lease/reset requests use the authenticated fixed-slot account, `x-eval-reset-secret` and `x-eval-lease-id`. Live mutation requests retain both headers and `x-eval-agent-variant`. The server must advertise `evalLease` and `evalReset` capabilities.

The process-local slot pool is a scheduling aid. The server lease establishes exclusion across separate evaluator processes. No live gate runs against a server that lacks that capability.
