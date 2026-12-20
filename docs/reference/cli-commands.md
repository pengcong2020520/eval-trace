# Commands

Run these commands from the repository root with Node.js 24 or later to launch local replay, export verified review datasets, run native protocol checks, evaluate or optimize agents, and execute acquisition campaigns. Evaluation and export outputs default to ignored `artifacts/`.

| Command | Result |
| --- | --- |
| `npm ci` | Install locked dependencies |
| `npm start` | Start replay, native Codex or an external agent according to configuration |
| `npm test` | Run Node contract tests |
| `npm run smoke` | Boot and finish one HTTP workflow |
| `npm run test:http` | Feedback-to-regression HTTP journey |
| `npm run test:browser` | Desktop and mobile browser journeys |
| `npm run eval:preflight` | Check live artifact admission without network calls |
| `npm run eval:dataset` | Export reviewed datasets and verify their files |
| `npm run eval:offline` | Fixture-backed L1 evaluation |
| `npm run eval:meta` | Deterministic L1 mutation self-check |
| `npm run eval:pack-upgrade` | Compare two declarative Agent Packs |
| `npm run eval:optimize` | Compile a candidate `SKILL.md` from disjoint train, val and holdout splits |
| `npm run eval:calibrate` | Calibrate a two-order binary LLM judge and compute Rogan–Gladen estimates |
| `npm run eval:compare` | Compare baseline and candidate variants across `pass^k`, multi-turn `/revise` and 4D Pareto |
| `npm run docs:check` | Links, paths, env/CLI coverage and executable quickstart |
| `npm run test:deploy` | Boot packaged application |
| `npm run observability:prepare` | Verify optional external Langfuse queue and score configuration |
| `npm run verify` | All local merge gates |

| Entry point | Accepted flags | Behavior |
| --- | --- | --- |
| Replay CLI | `--tape-dir`, `--port`, `--host` | Sets the tape directory and listening address |
| Server (`app/server/main.mjs`), preflight (`app/scripts/eval-preflight.mjs`), offline gate (`app/scripts/offline-eval.mjs`) | `--agent-dir` | Mounts an external declarative Agent Pack or catalogue root (defaults to `APP_AGENT_DIR` or the built-in `app/agents/` catalogue) |
| Offline gate (`app/scripts/offline-eval.mjs`) | `--suite-file`, `--report`, `--inject-contract-regression` | Selects suite and report paths. `--inject-contract-regression` is test-only |
| Node test and syntax commands | `--test`, `--check` | Runs test files and syntax checks |

## Export and verify reviewed data

Download **All reviewed cases** from [Diagnostics](platform-console-api.md#reviewed-datasets) and save the archive as `artifacts/reviews.json`. With at least one L1 case that has a matching replay tape, run the following command.

```sh
npm run eval:dataset -- --input artifacts/reviews.json --target regression --dataset-version 1.0.0
npm run eval:dataset -- --verify artifacts/dataset-export/1.0.0/regression
npm run eval:offline -- --suite-file artifacts/dataset-export/1.0.0/regression/regression.json
```

For L2 candidates, select `--target calibration`. The resulting `calibration.json` includes the individual rubric and review receipt, and it requires independent review. The live calibration CLI rejects application annotations before making judge requests.

For optimization, use at least three distinct L1 inputs and reserve the holdout for final scoring.

```sh
npm run eval:dataset -- --input artifacts/reviews.json --target optimization --dataset-version 1.0.0 --split-ratios 0.6,0.2,0.2 --seed eval-trace-v1 --min-per-split 1
npm run eval:dataset -- --verify artifacts/dataset-export/1.0.0/optimization
```

- **Default split policy.** The example shows the default split policy. The exporter normalizes Unicode and whitespace in prompts and attachment contents, then compares attachments in path order. Equivalent inputs with matching assertions share one entry. The seed fixes the ordering. After reserving the minimum for each split, the largest remaining deficit gets the next case. Pass `train.json`, `val.json`, and `holdout.json` to the corresponding optimizer flags.
- **Blocking conditions.** Conflicting assertions or revisions, overlap with calibration inputs in the archive, and insufficient unique inputs block export.
- **Alternative inputs and flags.** The input may also be a JSON array or JSONL of application review records. For an already targeted browser download, provide only `--input` and optionally `--out-dir` to preserve its version and file hashes. Add `--validate-only` for a dry run.
- **Destination.** The default destination is `artifacts/dataset-export/<version>/<target>`. Each export requires a new directory.
- **Manifest and verification.** `dataset-manifest.json` records the version, sample totals, skipped and duplicate counts, slice counts, split policy where relevant, and SHA-256 of each data file including its trailing newline. Verification checks the manifest, exact file bytes, and split isolation. Keep a trusted copy of the manifest for provenance. To exercise the complete flow with synthetic reviews in temporary storage, run `node --test tests/eval-dataset-export.test.mjs`.

## Native protocol checks

Run `node --test tests/native.integration.test.mjs tests/observability.test.mjs tests/three-env-native.test.mjs` to exercise the pinned Codex harness against handwritten Responses protocol fixtures on macOS and Linux. Codex uses `--version` and `--listen`.

## Evaluation scripts

| Script | Flags | Result |
| --- | --- | --- |
| `app/scripts/eval-example.mjs` | None | Key-free workflow and fixture arithmetic |
| `app/scripts/eval-meta.mjs` | `--report` | Deterministic L1 mutation self-check |
| `app/scripts/eval-runner.mjs` | `--mode`, `--dataset`, `--repeat`, `--k`, `--timeout-ms`, `--report` | Fresh-account HTTP trials |
| `app/scripts/eval-pack-upgrade.mjs` | `--baseline-dir`, `--candidate-dir`, `--dataset`, `--provider`, `--repeat`, `--output`, `--calibration`, `--rubric` | L1, optional L2, pass^k and Pareto comparison |
| `app/scripts/eval-dataset.mjs` | `--input`, `--target`, `--dataset-version`, `--out-dir`, `--split-ratios`, `--seed`, `--min-per-split`, `--validate-only`, `--verify` | Versioned datasets and manifest verification |
| `app/scripts/eval-optimize.mjs` | `--agent-dir`, `--skill-id`, `--train`, `--val`, `--holdout`, `--provider`, `--max-rounds`, `--candidates`, `--min-holdout`, `--out-dir`, `--report`, `--rubric`, `--calibration` | Pure Node skill search and untouched holdout admission; see [the guide](../guides/optimize-agent-skill.md) |
| `app/scripts/eval-calibrate.mjs` | `--annotations`, `--rubric`, `--out`, `--predictions`, `--allow-fixtures` | One-command two-order judge calibration with Rogan–Gladen CI |
| `app/scripts/eval-compare.mjs` | `--agent-dir`, `--baseline`, `--candidate`, `--dataset`, `--repeat`, `--calibration`, `--out-json`, `--out-md`, `--provider`, `--timeout-ms`, `--fail-on-regression`, `--save-db`, `--baseline-label`, `--candidate-label`, `--git-ref`, `--single` | Variant comparison with `pass^k` / `pass@k`, multi-turn `/revise` retention, 4D Pareto and optional SQLite persistence |
| `app/scripts/eval-judge.mjs` | `--input`, `--rubric`, `--calibration`, `--admission`, `--report` | Two-order judgment |
| `app/scripts/eval-pareto.mjs` | `--input`, `--mode`, `--calibration`, `--candidate-id`, `--baseline-id`, `--report` | Accuracy/cost frontier |
| `app/scripts/eval-security.mjs` | `--mode`, `--timeout-ms`, `--report` | Boundary or live redteam |
| `app/scripts/eval-l3.mjs` | `--dataset`, `--report` | Native pass^3 gate |
| `npm run eval:acquisition:tcm --` | `--seed`, `--knowledge`, `--output`, `--p0-url` | [Simulated Pi consultation](acquisition-campaign.md) requires a library via `--knowledge` or `APP_TCM_LIBRARY`. Supports optional P0 import. |
| `npm run eval:acquisition:campaign --` | `--runtime`, `--harness-root`, `--agent-package`, `--seed`, `--output`, `--model`, `--p0-url` | HTTP platform collection, durable multi-user queue, a native or direct model run and sandbox receipts |
| `npm run eval:acquisition:review --` | Run JSON path | Eight complete customer journeys derived from actual artifacts |
| `app/eval/acquisition/diagnose.mjs` | Run JSON path, `--rubric`, `--follow`, `--resume`, `--model`, `--p0-url` | Diagnostic-only semantic review; existing results and interrupted attempts remain traceable |

Evaluation modes are `fixture` and `live`. Security modes are `boundary` and `live`. Missing required live provenance fails before a success receipt. Reports default to ignored `artifacts/`.

### Optimize a skill

`eval:optimize` searches for skill patches and writes a report plus a sibling `SKILL.md.patch` without modifying the source pack.

| Flag | Default or values | Purpose |
| --- | --- | --- |
| `--agent-dir` | Required | Points to a standalone declarative pack or catalogue root |
| `--skill-id` | Required | Selects a skill in its stable version |
| `--train`, `--val`, `--holdout` | Required | Separate nonempty case JSON files |
| `--provider` | `native` (default), `external`, `replay` | Execution provider |
| `--max-rounds` | `3` | Maximum search rounds |
| `--candidates` | `2` | Candidates per round |
| `--min-holdout` | `0.90` | Minimum holdout score |
| `--out-dir` | Optional | Writes a new `<agentId>@<patch-version>/` pack and never replaces the source |
| `--report` | `artifacts/skill-optimizer.json` | Report path. Writes `SKILL.md.patch` beside it |
| `--rubric`, `--calibration` | Optional pair | Must be supplied together to enable the calibrated binary L2 judge |

The built-in proposer uses the already documented `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY`, and `CODEX_MODEL` variables. The CLI returns exit code `1` for missing arguments, invalid or overlapping splits, proposer failures, and holdout rejection.

### Calibrate an L2 judge

`eval:calibrate` validates a binary judge against human gold reviews, writes Rogan–Gladen corrected prevalence and bootstrap 95% CI, and exits non-zero if any gate fails.

| Flag | Default or values | Purpose |
| --- | --- | --- |
| `--annotations` | Required | JSON or JSONL gold review file |
| `--rubric` | Required | Rubric JSON file or inline JSON/text |
| `--repeats` | One swapped pair per sample (`2`–`10` supported) | Tests repeatability on fresh binary judgments |
| `--predictions` | Optional | Data used for prevalence correction and bootstrap 95% CI (defaults to the validation split) |
| `--out` | `artifacts/calibration.json` | Calibration artifact path |
| `--allow-fixtures` | Off | Strictly for offline fixture demos (`provenance: "fixture-demo"`) |

Without `--allow-fixtures`, `eval:calibrate` requires live judge credentials (`EVAL_JUDGE_URL`, `EVAL_JUDGE_API_KEY`, `EVAL_JUDGE_MODEL`) and invokes two-order position-swapped judgments. It enforces `N >= 50`, `positives >= 20`, `negatives >= 20`, two-order consistency, and `TPR >= 0.90` / `TNR >= 0.90`.

Use `--repeats 2` with `eval:calibrate` to test repeatability on fresh binary judgments. With 2–10 repeats, every pair requires two fresh requests. Changed candidate or baseline verdicts, a reused request ID, fixtures, or precomputed judgments block repeated calibration. The artifact records the evidence in `repeatStability`. The human sample count stays unchanged.

### Compare agent variants

`eval:compare` writes JSON and Markdown reports covering L1 pass rate, multi-turn `/revise` retention, `pass^k` vs `pass@k`, per-case outputs/checks/failures/usage/roleSteps, and the 4D Pareto frontier.

| Flag | Default or values | Purpose |
| --- | --- | --- |
| `--agent-dir` | `app/agents/` | Built-in catalogue or custom pack root |
| `--baseline`, `--candidate` | Variant selectors | Selects baseline and candidate variants |
| `--single` | Off | Evaluates only the selected baseline variant and writes a single `eval-run` snapshot |
| `--dataset` | `app/eval/golden-dataset/core-l1.json` | JSON or JSONL dataset |
| `--repeat` | `3` | Trial count `k` |
| `--provider` | `replay` (default), `native`, `external` | Execution provider |
| `--calibration` | Optional | Applies Rogan–Gladen L2 correction |
| `--fail-on-regression` | Off | Exits with status `1` whenever candidate `l1PassRate`, `passAllK`, or `reviseRetentionRate` regresses below baseline |
| `--timeout-ms` | `1,000`–`3,600,000` ms | Whole trial budget. Also sets the per-call timeout (capped at `1,500,000` ms) for an external provider without `EXTERNAL_AGENT_TIMEOUT_MS` |
| `--save-db <dataDir>` | Optional | Persists evaluated baseline and candidate snapshots directly into `<dataDir>/eval-trace.sqlite` (`eval_run_records`) |
| `--baseline-label`, `--candidate-label`, `--git-ref` | Optional | Metadata saved with `--save-db` |
| `--out-json` | `artifacts/eval-compare.json` | JSON report output path |
| `--out-md` | `artifacts/eval-compare.md` | Markdown report output path |

Without `--timeout-ms`, `EVAL_TRIAL_TIMEOUT_MS` sets the whole trial budget. Otherwise an external run with `EXTERNAL_AGENT_TIMEOUT_MS` derives one from workflow steps and revision rounds, and other runs use 180,000 ms.

> [!IMPORTANT]
> When an external adapter declares `usage.source: "replay-fixture"`, comparison reports and saved runs retain `replay-fixture` provenance, and reports set `syntheticEvidence: true`. This labels deterministic replay evidence and never represents real-model or real-video evidence.

The 4D Pareto calculation follows the same rules for all providers. See the [short video growth pack](../../examples/short-video-growth/README.md) for a deterministic four-role example.

### Verify observability and live security

- `node scripts/prepare-observability.mjs` verifies the optional external queue.
- `node --env-file=.env scripts/langfuse-v4-smoke.mjs --resume` resumes a synthetic Langfuse acceptance run from its sanitized checkpoint. `--resume` belongs to this script. Its remote endpoint must be configured independently.
- `node --env-file=.env app/scripts/eval-security.mjs --mode live --timeout-ms 480000` is the opt-in live security example. It exercises generated attack cases rather than reviewed business gold.

## Acquisition campaigns

The acquisition campaign runs real models against simulated platforms and users. See [multi-user acquisition](acquisition-campaign.md) for the runnable path, retry instructions, and evidence boundaries.

| Flag | Behavior |
| --- | --- |
| `--agent-package` | Selects another package implementing the same sandbox contract (default versioned under `app/eval/acquisition/subject/`) |
| `--runtime` | `native` (default) runs the full tool loop. `direct` requests a structured decision from the free OpenCode model and stores the artifact locally. The two paths have different runtime identities |
| `--harness-root` | Required for native runs only |
| `--seed` | Selects deterministic platform post order |
| `--output` | Must name a new directory |
| `--p0-url` | Submits completed journeys to the review service. Without this flag it writes only local evidence |
| `--model subq-savant-1.4-free` | Requires the zero-price route (accepted by both the campaign and the diagnostic reviewer) |
| `--model deepseek-v4.1-flash` | Selects the default model (accepted by both the campaign and the diagnostic reviewer) |
