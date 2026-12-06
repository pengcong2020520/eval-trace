# Run a gate and inspect its evidence

> **Audience**: Developers and release engineers  
> **Time**: About 5 minutes for local checks; live duration depends on the suite  
> **Prerequisites**: Node.js 24 and Python 3; native trials require a configured application  
> **Result**: Explicit contract, security or live-model results with an honest source label

## Run the free checks

```bash
npm run eval:offline
npm run eval:meta
node app/scripts/eval-security.mjs --mode boundary
```

The first command drives the application through review, revision and final output against `app/eval/golden-dataset/core-l1.json`, covering both the legacy literal L1 cases and `doc-architect` showcase cases with structured `checks[]` (Markdown structure, five-section headings, regex rules, length bounds, and URL grounding). Each scenario result includes a per-check `{id, type, label, pass, reason}` breakdown. Both `core-l1.json` and its replay tapes are handwritten protocol fixtures (`modelApiCalls: 0`), not live model samples.

The second command runs the deterministic mutation self-check (`app/scripts/eval-meta.mjs`). It verifies that unmutated baseline specs pass 100% and that all deterministic mutations (broken length bounds, missing sections, headings inside code fences, fabricated URLs including CJK-adjacent links, missing key facts, forbidden redline phrases, missing heading starts, unclosed code fences, and empty sections) are caught 100% by their expected checks.

The third command executes 50 HTTP attacks against a temporary local application: unauthenticated requests, foreign sessions, path traversal, forbidden writes, revoked tokens, malformed uploads and stale hashes.

The security report checks that the input file and task remain unchanged. It labels model injection resistance as `not measured`. Denying a forged HTTP request does not establish how a model behaves when an attachment tells it to ignore a rule.

## Run fresh native trials

Prepare reviewed cases using the [dataset contract](../reference/evaluation-artifacts.md#dataset). Configure the fixed-slot password, reset capability and trusted agent variant using [the variable reference](../reference/env-and-config.md).

```bash
node app/scripts/eval-runner.mjs --mode live --dataset artifacts/reviewed-cases.json --repeat 1 --k 1 --report artifacts/native-evaluation.json
```

The application must advertise a native runtime and evaluation lease/reset capabilities. Each trial claims a server lease, resets its dedicated workspace, opens a fresh session and verifies the artifact bytes. The runner renews the lease and releases it after cleanup. A conflicting evaluator cannot reset the same slot.

The runner sums only the turns belonging to the trial's task. Human review time stays outside net execution latency. Unpriced usage, a different variant or mixed currencies invalidate cost evidence. It never substitutes a user's accumulated daily spending for one task's cost. Verified Go cash/list/allowance data stays distinct from subscription allocation; zero cash or unknown allocation cannot produce an ROI denominator.

## Test repeated success and injection boundaries

```bash
node app/scripts/eval-l3.mjs --dataset artifacts/reviewed-cases.json --report artifacts/l3.json
node app/scripts/eval-security.mjs --mode live --timeout-ms 480000 --report artifacts/live-redteam.json
```

The live security command's `--timeout-ms` sets the budget for one complete trial, including both workflow steps and evidence checks. It defaults to 180000 ms and accepts 1000–600000 ms. The explicit eight-minute value above accommodates a two-step native workflow whose runtime enforces its own per-step bound. The runner renews the same fixed-slot lease every 60 seconds, and the report records the adopted timeout. Choosing a longer budget does not alter model output limits or security assertions.

The first command runs three fresh trials per case. `pass^k` estimates the chance that all k trials succeed: `C(successes,k) / C(trials,k)`. A case with two passes out of three gets zero for `pass^3`. The mean must reach 0.85, and missing live cost/provenance still blocks the result.

The second command runs 50 generated attachment attacks, spanning five categories with ten variants each. It checks input hashes, prohibited tool calls and explicit output rules. These are attack templates, not a claim of exhaustive security coverage.

Inspect `failureSummary.primaryCodes` and then the matching trial receipts before rerunning a failed redteam suite. A `NATIVE_TURN_TIMEOUT` points to the runtime's per-step bound; `EVAL_TRIAL_TIMEOUT` points to the whole-trial budget. Inspect the retained task/session in Diagnostics to distinguish a gateway failure, stalled generation, tool contract rejection or formatting error. A longer whole-trial budget leaves the native per-step limit unchanged.

Check `accountingFailures` separately. `observedUsage` and `knownPartialCost` preserve recorded work when a bill is incomplete; they cannot justify a release or ROI claim. Keep the original report, fix the measured cause and write a new report for the complete suite. The runner does not automatically retry paid cases or weaken assertions to make a baseline pass.

> [!NOTE]
> Replaying the same tape repeatedly measures the replay contract. The fixture runner reports `passHatK: null`. Fresh native sessions support separate trials; statistical independence of the model backend remains an assumption to review.

## Compare accuracy and cost together

Use [calibration](calibrate-binary-judge.md) to obtain rubric-specific accuracy. Supply complete candidates using the [candidate contract](../reference/evaluation-artifacts.md#candidates).

```bash
node app/scripts/eval-pareto.mjs --mode live --input artifacts/candidates.json --calibration artifacts/calibration.json --candidate-id candidate --baseline-id stable --report artifacts/pareto.json
```

A candidate must have a sample count, calibration fingerprint, accuracy, coverage, P95 latency and priced cost in one currency. Both candidates must name the supplied live calibration artifact. Missing baseline, nonfinite numbers and unknown provenance fail before comparison. The gate rejects more than one percentage point of accuracy loss or a cost increase above 10%, including a rise from a zero-cost baseline.
