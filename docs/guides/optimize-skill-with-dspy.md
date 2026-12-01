# Validate data, then compile a skill offline

> **Audience**: Engineers optimizing an existing skill  
> **Time**: About 5 minutes for validation; model compilation can take longer  
> **Prerequisites**: Python 3; real compilation also needs DSPy and configured model/judge APIs  
> **Result**: A data validation receipt, or a skill exported after a real holdout gate

An optimizer can memorize examples that later appear in its test set. A high score then tells you little about new tasks. Separate the inputs before asking the optimizer to improve the instruction.

## Validate the shipped examples without a model

```bash
python3 app/eval/dspy-opt/compile_skill.py --mode validate-only --train app/eval/dspy-opt/fixtures/train.jsonl --val app/eval/dspy-opt/fixtures/val.jsonl --holdout app/eval/dspy-opt/fixtures/holdout.jsonl
```

```text
{"mode": "validate-only", "modelCalls": 0, "compiled": false, "counts": {"train": 3, "val": 3, "holdout": 3}, "inputFingerprint": "c6266526d456a3caab06a4b893af382f1da69306cc5c2b8eb49c8b5b766d4725"}
```

These small datasets are handwriting fixtures. Validation checks their shape and separation. It never contacts a model, requires no DSPy installation and cannot write a compiled program or skill.

## Prepare reviewed data

Each JSONL row contains `id`, `source_documents`, `user_goal`, `must_include` and `must_exclude`. At least one text assertion is required. Real compilation additionally requires `source: "human-reviewed"` and a `review` object with `source: "human-review"`, `reviewerId` and `reviewedAt`.

Use distinct training, validation and holdout files. IDs and normalized input fingerprints must be disjoint, including within each file. Changing an ID or adding whitespace to a copied example does not make it a new input. Keep at least 20 untouched holdout examples.

## Compile with a calibrated judge

Install the separately pinned offline dependency:

```bash
python3 -m pip install -r app/eval/dspy-opt/requirements.txt
```

Configure the model and judge variables in [Environment and configuration](../reference/env-and-config.md). Obtain a live calibration artifact for the exact rubric, judge model and revision using [the calibration guide](calibrate-binary-judge.md).

```bash
python3 app/eval/dspy-opt/compile_skill.py --mode compile --train artifacts/train-reviewed.jsonl --val artifacts/val-reviewed.jsonl --holdout artifacts/holdout-reviewed.jsonl --model your-model --judge-model your-judge-model --judge-model-revision your-immutable-revision --calibration artifacts/calibration.json --out-program artifacts/compiled-program.json --out-skill artifacts/compiled-SKILL.md
```

The script runs DSPy MIPROv2 on the training and validation sets. It then evaluates the compiled instruction on the untouched holdout, using deterministic text checks and the admitted two-order binary judge. Python uses the same response-revision or explicitly configured Go catalog policy and conversation headers as Node. The calibration's policy, transport and catalog digest must match. Any judge transport failure blocks export. The holdout score must reach 90%; `--min-holdout` can raise that threshold.

Only a passing real compilation exports files. Existing output files are preserved. The JSON contains static instructions, compiled examples and the receipt; it excludes the model connection object and its credentials. The exported skill records the holdout count and calibration fingerprint. Review it as a code change and rerun the ordinary application gates.

> [!IMPORTANT]
> The repository verifies Python syntax, dataset validation and failure gates. No live DSPy quality result is claimed until a configured run produces its actual holdout receipt.

Python remains an offline tool. The Node application does not import it or require DSPy in its production runtime.
