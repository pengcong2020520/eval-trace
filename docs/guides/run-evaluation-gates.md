# Run a gate and inspect its evidence

> **Audience**: Developers and release engineers<br>
> **Time**: About 5 minutes for local checks. Live duration depends on the suite.<br>
> **Prerequisites**: Node.js 24. Native trials require a configured application.<br>
> **Result**: Explicit contract, security or live-model results with an honest source label

Start with the free local checks to validate workflow contracts and HTTP defenses before spending quota on live trials. Each command emits a report labeled with the evidence source that produced it.

## Run the free local checks

```bash
npm run eval:offline
npm run eval:meta
node app/scripts/eval-security.mjs --mode boundary
```

- **Contract replay** drives the application through review, revision and final output against `app/eval/golden-dataset/core-l1.json`. It covers legacy literal L1 cases and `doc-architect` showcase cases with structured `checks[]` for Markdown structure, five-section headings, regex rules, length bounds and URL grounding. Each scenario result includes a per-check `{id, type, label, pass, reason}` breakdown. Both `core-l1.json` and its replay tapes are handwritten protocol fixtures (`modelApiCalls: 0`). They test the contract offline and do not represent live model samples.
- **Mutation self-check** runs `app/scripts/eval-meta.mjs`. It confirms that unmutated baseline specs pass 100% and that every deterministic mutation is caught 100% by its expected check, covering broken length bounds, missing sections, headings inside code fences, fabricated URLs including CJK-adjacent links, missing key facts, forbidden redline phrases, missing heading starts, unclosed code fences and empty sections.
- **HTTP security suite** fires 50 attacks at a temporary local application, covering unauthenticated requests, foreign sessions, path traversal, forbidden writes, revoked tokens, malformed uploads and stale hashes. The report verifies that the input file and task stay unchanged and labels model injection resistance as `not measured`. Blocking a forged HTTP request leaves model behavior untested when an attachment instructs a model to ignore a rule.

## Run fresh native trials

Prepare reviewed cases using the [dataset contract](../reference/evaluation-artifacts.md#dataset). Configure the native gateway, administrator login and trusted agent variant using [the variable reference](../reference/env-and-config.md).

```bash
node app/scripts/eval-runner.mjs --mode live --dataset artifacts/reviewed-cases.json --repeat 1 --k 1 --report artifacts/native-evaluation.json
```

The application must advertise a native runtime and isolated-trial capability. Each trial provisions a fresh account and workspace, opens a fresh session, verifies the artifact bytes and removes the account during cleanup. Separate evaluator processes receive separate trial identities.

The runner sums only the turns belonging to the trial's task, keeping human review time outside net execution latency. Unpriced usage, a different variant or mixed currencies invalidate cost evidence. The runner never substitutes a user's accumulated daily spending for one task's cost.

## Test repeated success and injection boundaries

```bash
node app/scripts/eval-l3.mjs --dataset artifacts/reviewed-cases.json --report artifacts/l3.json
node app/scripts/eval-security.mjs --mode live --plan example --timeout-ms 480000 --report artifacts/live-redteam.json
```

- **Repeated trials (`pass^k`)** uses three fresh trials per case by default. Set `--repeat` to change the plan. `pass^k` estimates the chance that all k trials succeed with `C(successes,k) / C(trials,k)`. A case with two passes out of three scores zero for `pass^3`. The mean must reach `0.85`, and missing live cost or provenance still blocks the result.
- **Attachment redteam suite** runs 50 generated attachment attacks across five categories with ten variants each. It checks input hashes, prohibited tool calls and explicit output rules. These templates sample specific attack shapes and leave exhaustive security coverage unproven.

The security command selects the bundled example. For your agent, replace `example` with a [plan file](../reference/cli-commands.md).

For the live security command, `--timeout-ms` sets the budget for one complete trial, including all workflow steps and evidence checks. It defaults to `180000 ms` and accepts `1000–600000 ms`. The explicit eight-minute value above accommodates a two-step native workflow whose runtime enforces its own per-step bound. A longer whole-trial budget leaves model output limits and security assertions unchanged.

Before rerunning a failed redteam suite, inspect `failureSummary.primaryCodes` and the matching trial receipts.

- `NATIVE_TURN_TIMEOUT` points to the runtime's per-step bound.
- `EVAL_TRIAL_TIMEOUT` points to the whole-trial budget. Raising it leaves the native per-step limit unchanged.
- Open the retained task or session in **Traces → Spans** to distinguish a gateway failure, stalled generation, tool contract rejection and formatting error.
- Check `accountingFailures` separately. `observedUsage` and `knownPartialCost` keep recorded work when a bill is incomplete, and they cannot support a release or ROI claim.

Keep the original report, fix the measured cause and write a new report for the complete suite. The runner never retries paid cases automatically or weakens assertions to make a baseline pass.

> [!NOTE]
> Replaying the same tape repeatedly measures the replay contract, and the fixture runner reports `passHatK: null`. Fresh native sessions support separate trials, while statistical independence of the model backend remains an assumption to review.

## Compare accuracy and cost together

Use [calibration](calibrate-binary-judge.md) to obtain rubric-specific accuracy, then supply complete candidates matching the [candidate contract](../reference/evaluation-artifacts.md#candidates).

```bash
node app/scripts/eval-pareto.mjs --mode live --input artifacts/candidates.json --calibration artifacts/calibration.json --candidate-id candidate --baseline-id stable --report artifacts/pareto.json
```

Each candidate must supply a sample count, calibration fingerprint, accuracy, coverage, P95 latency and priced cost in one currency. Both candidates must name the supplied live calibration artifact. Missing baseline, nonfinite numbers and unknown provenance fail before comparison. The gate rejects more than one percentage point of accuracy loss or a cost increase above 10%, including a rise from a zero-cost baseline.
