# Check a binary judge before trusting it

> **Audience**: Evaluation engineers preparing a reviewed gold set  
> **Time**: 5 minutes to run the fixture; review time depends on the domain  
> **Prerequisites**: Node.js 24; live admission additionally needs reviewed examples and a configured judge  
> **Result**: A calibration artifact bound to one rubric and judge revision

A judge that approves everything makes a weak agent look reliable. Check whether it catches both good and bad answers before using its scores in a release decision.

## Start with the arithmetic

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

The 60 handwritten labels demonstrate the calculation. They are not human-reviewed business examples or observations from a model. The artifact in `artifacts/eval-example.json` cannot admit a live judge.

## Build the actual review set

For each rubric, collect at least 50 distinct input/output pairs, including at least 20 human passes and 20 human failures. Store the reviewer identity and review time. Choose the first failure in the chain; a downstream symptom is not another independent example.

Run the same judge prompt used for release evaluation. The client compares the candidate and baseline twice, swapping their order. Each verdict must quote a substring from the answer it evaluates. Both orders must agree.

The record contract and artifact fields are in [Evaluation artifacts](../reference/evaluation-artifacts.md). Store model names, revision identifiers and rubric text with the review set. `response-revision` requires the response's `system_fingerprint` or `model_revision`. `declared-model` binds the configured and returned model IDs when the gateway does not expose a revision; it is a weaker identity claim. A changed rubric, policy or model revision requires a new calibration.

## Select revision evidence

Set `EVAL_JUDGE_REVISION_POLICY=response-revision` and `EVAL_JUDGE_MODEL_REVISION` when the gateway echoes a stable revision. If it only returns a model ID, use `declared-model` and record that weaker provenance in the calibration artifact. The request model must exactly match the response model; gateways cannot silently rewrite it. Both judge orders use separate request IDs and the same trusted rubric.

## Check the set

Supply your reviewed JSON records and rubric file, then run:

```bash
node app/scripts/eval-calibration.mjs --mode live --input artifacts/reviewed-gold.json --rubric artifacts/rubric.json --model your-judge-model --model-revision your-immutable-revision --report artifacts/calibration.json
```

The command rejects duplicate examples, mismatched content hashes, reused request receipts, missing quoted evidence and order disagreement. It also rejects sensitivity or specificity below 0.90. Sensitivity is the fraction of human passes the judge accepts; specificity is the fraction of human failures it rejects.

> [!IMPORTANT]
> The schema verifies declared provenance and its consistency. It cannot prove that a claimed reviewer is a real human. Keep your review records and audit process alongside the artifact.

## Use the admitted judge

Configure the judge variables listed in [Environment and configuration](../reference/env-and-config.md), then provide an input file with `input`, `candidateOutput` and `baselineOutput`.

```bash
node app/scripts/eval-judge.mjs --admission release --input artifacts/pair.json --rubric artifacts/rubric.json --calibration artifacts/calibration.json --report artifacts/judgment.json
```

`--admission calibration` collects judge observations before admission. Its result is explicitly ineligible for release. A missing model, key, revision or valid calibration returns exit code 1. There is no successful skipped-live result.

Rogan–Gladen correction estimates how many passes remain after accounting for the judge's false positives and false negatives. Apply it to the rubric that was calibrated. Combining several rubrics changes the error rates; calibrate that combined decision separately rather than reusing one rubric's matrix.
