# 4. L2 binary judging and Rogan–Gladen calibration

Goal: measure a semantic judge's errors before using its pass rate. Implementations: `app/eval/judge.mjs`, `app/eval/calibration.mjs`, and `app/scripts/eval-calibrate.mjs`.

## Replace Likert vibes with an atomic decision

A 1–5 score hides the release question, encourages rubric bundles, and makes a 3 hard to reproduce. Different judges and prompts can use the middle values differently, so averaging them does not establish correctness.

Write one binary instruction with an explicit Pass and Fail boundary. For example: “Pass only if the output preserves all confirmed numeric limits and labels every unresolved item as unresolved.” Do not combine factuality, style, completeness, and safety in one rubric; each combination has a different confusion matrix and needs separate calibration.

`createBinaryJudge()` evaluates candidate and baseline twice: candidate-first and baseline-first. Each answer receives a boolean plus exact nonempty evidence quotes. The two candidate verdicts and two baseline verdicts must agree, request IDs must be distinct, the returned model must match, and configured revision evidence must validate. Otherwise the judgment fails rather than selecting the more convenient order.

## Pass the live calibration gate

Collect distinct human-reviewed input/output pairs for the exact rubric. The hard gates are:

- `N >= 50` total examples;
- human positives `TP + FN >= 20` and negatives `TN + FP >= 20`;
- `TPR = TP / (TP + FN) >= 0.90`;
- `TNR = TN / (TN + FP) >= 0.90`;
- two-order agreement and unique live request receipts for every example.

`TPR` measures acceptance of human passes; `TNR` measures rejection of human failures. Reviewer identity/time, content hashes, rubric, prompt version, model, model revision, and revision policy bind the artifact. `declared-model` is weaker than `response-revision`; a changed rubric, prompt, or model identity needs new calibration.

Configure `EVAL_JUDGE_URL`, `EVAL_JUDGE_API_KEY`, and `EVAL_JUDGE_MODEL`, then run:

```bash
npm run eval:calibrate -- --annotations artifacts/gold.jsonl --rubric artifacts/rubric.json --predictions artifacts/predictions.jsonl --out artifacts/calibration.json
```

`--annotations` and `--predictions` accept JSON or JSONL. Without `--predictions`, prevalence uses the calibration validation split. `--allow-fixtures` exists only for offline demonstrations and writes `provenance:"fixture-demo"`; it cannot produce live-calibrated evidence.

## Correct observed prevalence

For observed judge pass rate `p`, true-positive rate `TPR`, and true-negative rate `TNR`:

```text
thetaHat = clamp((p + TNR - 1) / (TPR + TNR - 1), 0, 1)
```

The denominator must exceed `0.1`; otherwise the judge is not identifiable enough for correction. Clamping keeps the estimate in `[0,1]`, but does not remove sampling uncertainty or make a weak judge useful.

The command performs a deterministic seeded bootstrap with 2,000 iterations. It resamples predictions, positive calibration outcomes, and negative calibration outcomes, recomputes the correction, and takes percentile 95% CI bounds. If a bootstrap denominator is at most `0.1`, that replicate falls back to the original TPR/TNR. Keep observed rate, corrected rate, CI, seed, counts, and provenance together.

Calibration arithmetic cannot prove that a declared reviewer was human or that future data matches the gold set. Keep release cases separate from calibration examples. Use the admitted artifact in multi-turn and Pareto comparisons in [chapter 5](05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md).
