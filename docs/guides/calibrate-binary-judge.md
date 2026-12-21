# Check a binary judge before trusting it

> **Audience**: Evaluation engineers preparing a reviewed gold set<br>
> **Time**: 5 minutes to run the fixture. Review time depends on the domain<br>
> **Prerequisites**: Node.js 24. Live admission additionally needs reviewed examples and a configured judge<br>
> **Result**: A calibration artifact bound to one rubric and judge revision

A judge that approves everything makes a weak agent look reliable. Before using binary judge scores in a release decision, follow this guide to measure sensitivity and specificity on a human-reviewed set and create a calibration artifact bound to one rubric and model revision.

## Verify the calibration arithmetic (5 minutes)

Run the two commands below to inspect the calculation locally.

```bash
node app/scripts/eval-example.mjs
```

```text
{
  "source": "fixture",
  "modelApiCalls": 0,
  "workflowPassed": 1,
  "workflowFailed": 0,
  "fixtureTPR": 1,
  "fixtureTNR": 1,
  "eligibleForLive": false
}
```

The 60 handwritten labels demonstrate the calculation only. They are neither human-reviewed business examples nor observations from a model. The artifact in `artifacts/eval-example.json` cannot admit a live judge.

## Build the human-reviewed gold set
For in-app reviews, [freeze the Test split and run the server judge](prepare-human-review.md#calibrate-from-the-console). The CLI path below takes independently reviewed records and a separate rubric. For older cases, administrators can fetch the [versioned review archive](../reference/platform-console-api.md#reviewed-datasets). An exported candidate still needs independent review.
If you used [blind review](prepare-human-review.md), download **独立复核集** and the matching rubric in **标注成果**. Supply the reviewed file to `--annotations` and the rubric to `--rubric`. The candidate export still needs independent review.

For each rubric, collect at least 50 distinct input/output pairs, including at least 20 human passes and 20 human failures. Store the reviewer identity and review time. Choose the first failure in the chain so downstream symptoms do not count as separate independent examples.

Run the same judge prompt used for release evaluation. The client compares the candidate and baseline twice, swapping their order. Each verdict must quote a substring from the answer it evaluates, and both orders must agree.

The record contract and artifact fields live in [Evaluation artifacts](../reference/evaluation-artifacts.md). Store model names, revision identifiers, and rubric text with the review set. Any changed rubric, policy, or model revision requires a new calibration.

## Choose revision provenance

`response-revision` requires the response's `system_fingerprint` or `model_revision`. `declared-model` binds the configured and returned model IDs when the gateway does not expose a revision, which is a weaker identity claim.

Set `EVAL_JUDGE_REVISION_POLICY=response-revision` and `EVAL_JUDGE_MODEL_REVISION` when the gateway echoes a stable revision. If it only returns a model ID, use `declared-model` and record that weaker provenance in the calibration artifact. The request model must match the response model exactly so gateways cannot silently rewrite it. Both judge orders use separate request IDs and the same trusted rubric.

## Validate the review set

Supply your reviewed JSON or JSONL records and rubric file, then run the validation command.

```bash
npm run eval:calibrate -- --annotations artifacts/reviewed-gold.json --rubric artifacts/rubric.json --out artifacts/calibration.json
```

The command rejects duplicate examples, mismatched content hashes, reused request receipts, missing quoted evidence, and order disagreement. It also rejects sensitivity or specificity below 0.90. Sensitivity is the fraction of human passes the judge accepts. Specificity is the fraction of human failures it rejects.

> [!IMPORTANT]
> The schema verifies declared provenance and its consistency. It cannot prove that a claimed reviewer is a real human. Keep your review records and audit process alongside the artifact.

## Run the admitted judge

Configure the judge variables listed in [Environment and configuration](../reference/env-and-config.md), then provide an input file containing `input`, `candidateOutput`, and `baselineOutput`.

```bash
node app/scripts/eval-judge.mjs --admission release --input artifacts/pair.json --rubric artifacts/rubric.json --calibration artifacts/calibration.json --report artifacts/judgment.json
```

`--admission calibration` collects judge observations before admission, and its result is explicitly ineligible for release. A missing model, key, revision, or valid calibration returns exit code 1. There is no successful skipped-live result.

Rogan–Gladen correction estimates how many passes remain after accounting for the judge's false positives and false negatives. Apply it only to the calibrated rubric. Combining several rubrics changes the error rates, so calibrate that combined decision separately.
