# 4. L2 binary judging and Rogan–Gladen calibration

Measure a semantic judge's error rates against human labels before trusting its pass rate on candidate evaluations. This chapter uses `app/eval/judge.mjs`, `app/eval/calibration.mjs`, and `app/scripts/eval-calibrate.mjs` to produce a calibrated L2 artifact with a 95% confidence interval.

## Define one binary rubric per dimension

A 1–5 Likert score hides the release decision, bundles unrelated criteria together, and makes a middle score of 3 hard to reproduce. Different judges and prompts place that middle value differently, so averaging scores fails to establish correctness.

Write a single binary instruction with explicit Pass and Fail boundaries.

> Pass only if the output preserves all confirmed numeric limits and labels every unresolved item as unresolved.

Keep factuality, style, completeness, and safety in separate rubrics. Each combination carries its own confusion matrix and requires independent calibration.

## Require two-order agreement before trusting a verdict

`createBinaryJudge()` evaluates candidate and baseline twice, once candidate-first and once baseline-first. Each call returns a boolean verdict paired with exact nonempty evidence quotes.

A verdict passes validation only when every check below succeeds.

- Both candidate verdicts agree and both baseline verdicts agree.
- Request IDs across calls are distinct.
- The returned model matches the configured model.
- Any configured revision evidence validates.

If any check fails, the judgment errors out without picking a more convenient order.

## Pass the live calibration gate

Collect distinct human-reviewed input and output pairs written for the exact rubric under test. Every calibration run must clear the hard gates below.

| Requirement | Threshold | Meaning |
| --- | --- | --- |
| Total examples | `N >= 50` | Minimum dataset size |
| Human positives | `TP + FN >= 20` | Minimum labeled passes |
| Human negatives | `TN + FP >= 20` | Minimum labeled failures |
| True-positive rate (`TPR`) | `TP / (TP + FN) >= 0.90` | Acceptance rate on human passes |
| True-negative rate (`TNR`) | `TN / (TN + FP) >= 0.90` | Rejection rate on human failures |
| Order and receipt checks | Every example | Two-order agreement and unique live request receipts |

The artifact binds reviewer identity and time, content hashes, rubric text, prompt version, model, model revision, and revision policy. `declared-model` provides weaker evidence than `response-revision`. Any change to the rubric, prompt, or model identity invalidates the artifact and requires a fresh calibration run.

Set `EVAL_JUDGE_URL`, `EVAL_JUDGE_API_KEY`, and `EVAL_JUDGE_MODEL`, then run the calibration script.

```bash
npm run eval:calibrate -- --annotations artifacts/gold.jsonl --rubric artifacts/rubric.json --predictions artifacts/predictions.jsonl --out artifacts/calibration.json
```

Both `--annotations` and `--predictions` accept JSON or JSONL. When you omit `--predictions`, prevalence comes from the calibration validation split. The `--allow-fixtures` flag exists only for offline demonstrations and writes `provenance:"fixture-demo"`, so it never produces live-calibrated evidence.

## Adjust observed pass rates with Rogan–Gladen and bootstrap CI

Given an observed judge pass rate `p`, true-positive rate `TPR`, and true-negative rate `TNR`, apply the Rogan–Gladen correction.

```text
thetaHat = clamp((p + TNR - 1) / (TPR + TNR - 1), 0, 1)
```

The denominator must exceed `0.1`. Values at or below `0.1` mean the judge lacks the identifiability needed for correction. Clamping keeps the result within `[0,1]`, though clamping neither removes sampling uncertainty nor fixes a weak judge.

The script runs a deterministic seeded bootstrap with 2,000 iterations. Each iteration resamples predictions, positive calibration outcomes, and negative calibration outcomes, recomputes the correction, and takes percentile 95% CI bounds. When a bootstrap replicate hits a denominator at or below `0.1`, that replicate falls back to the original `TPR` and `TNR`. Always keep the observed rate, corrected rate, CI, seed, counts, and provenance together in reports.

## Limits and next step

> [!NOTE]
> Calibration arithmetic cannot prove that a declared reviewer was human or that future production inputs match the gold set.

Keep release evaluation cases strictly separate from calibration examples. Once you have an admitted calibration artifact, move to multi-turn revisions and Pareto comparisons in [chapter 5](05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md).
