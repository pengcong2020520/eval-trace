# Commands

Run commands from the repository root with Node.js 24 or later.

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

The replay CLI accepts `--tape-dir`, `--port` and `--host`. The server (`app/server/main.mjs`), preflight (`app/scripts/eval-preflight.mjs`) and offline gate (`app/scripts/offline-eval.mjs`) accept `--agent-dir` to mount an external declarative Agent Pack or catalogue root (defaulting to `APP_AGENT_DIR` or the built-in `app/agents/` catalogue). The offline gate also accepts `--suite-file`, `--report` and test-only `--inject-contract-regression`. Node test and syntax commands use `--test` and `--check`.

## Export and verify reviewed data

Download **All reviewed cases** from [Diagnostics](platform-console-api.md#reviewed-datasets) and save the archive as `artifacts/reviews.json`. With at least one L1 case that has a matching replay tape, run

```sh
npm run eval:dataset -- --input artifacts/reviews.json --target regression --dataset-version 1.0.0
npm run eval:dataset -- --verify artifacts/dataset-export/1.0.0/regression
npm run eval:offline -- --suite-file artifacts/dataset-export/1.0.0/regression/regression.json
```

For L2 candidates, select `--target calibration`. The resulting `calibration.json` includes the individual rubric and review receipt. It requires independent review. The live calibration CLI rejects application annotations before making judge requests.

For optimization, use at least three distinct L1 inputs and reserve the holdout for final scoring.

```sh
npm run eval:dataset -- --input artifacts/reviews.json --target optimization --dataset-version 1.0.0 --split-ratios 0.6,0.2,0.2 --seed eval-trace-v1 --min-per-split 1
npm run eval:dataset -- --verify artifacts/dataset-export/1.0.0/optimization
```

The example shows the default split policy. The exporter normalizes Unicode and whitespace in prompts and attachment contents, then compares attachments in path order. Equivalent inputs with matching assertions share one entry. Conflicting assertions or revisions, overlap with calibration inputs in the archive and insufficient unique inputs block export. The seed fixes the ordering. After reserving the minimum for each split, the largest remaining deficit gets the next case. Pass `train.json`, `val.json` and `holdout.json` to the corresponding optimizer flags.

The input may also be a JSON array or JSONL of application review records. For an already targeted browser download, provide just `--input` and optionally `--out-dir` to preserve its version and file hashes. Add `--validate-only` for a dry run. The default destination is `artifacts/dataset-export/<version>/<target>`. Each export requires a new directory.

`dataset-manifest.json` records the version, sample totals, skipped and duplicate counts, slice counts, split policy where relevant, and SHA-256 of each data file including its trailing newline. Verification checks the manifest, exact file bytes and split isolation. Keep a trusted copy of the manifest for provenance. To exercise the complete flow with synthetic reviews in temporary storage, run `node --test tests/eval-dataset-export.test.mjs`.

## Native protocol checks

`node --test tests/native.integration.test.mjs tests/observability.test.mjs tests/three-env-native.test.mjs` runs the pinned Codex harness against handwritten Responses protocol fixtures on macOS and Linux. Codex uses `--version` and `--listen`.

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
| `npm run eval:acquisition:campaign --` | `--harness-root`, `--agent-package`, `--seed`, `--output`, `--model`, `--p0-url` | HTTP platform collection, durable multi-user queue, real native Agent and causal sandbox receipts |
| `npm run eval:acquisition:review --` | Run JSON path | Eight complete customer journeys derived from actual artifacts |
| `app/eval/acquisition/diagnose.mjs` | Run JSON path, `--rubric`, `--follow`, `--resume`, `--model`, `--p0-url` | Diagnostic-only semantic review; existing results and interrupted attempts remain traceable |

Evaluation modes are `fixture` and `live`; security modes are `boundary` and `live`. Missing required live provenance fails before a success receipt. Reports default to ignored `artifacts/`.

The acquisition campaign always uses real native model execution against simulated platforms and users. Its default Agent package is versioned under `app/eval/acquisition/subject/`; `--agent-package` selects another package implementing the same sandbox contract. `--harness-root` selects the installed scaffold core, `--seed` selects deterministic platform post order, and `--output` must name a new directory. See [the multi-user campaign](acquisition-campaign.md) for the runnable path and evidence boundaries.

For `eval:optimize`, `--agent-dir` points to a standalone declarative pack or catalogue root; `--skill-id` selects a skill in its stable version. `--train`, `--val` and `--holdout` are separate nonempty case JSON files. `--provider` accepts `native` (default), `external` or `replay`; search defaults to `--max-rounds 3`, `--candidates 2` and `--min-holdout 0.90`. `--out-dir` optionally receives a new `<agentId>@<patch-version>/` pack and never replaces the source. `--report` defaults to `artifacts/skill-optimizer.json`; a `SKILL.md.patch` is written beside it. Optional `--rubric` and `--calibration` must be supplied together to enable the calibrated binary L2 judge. The built-in proposer uses the already documented `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY` and `CODEX_MODEL` variables. The CLI returns exit code 1 for missing arguments, invalid or overlapping splits, proposer failures, and holdout rejection.

Use `--repeats 2` with `eval:calibrate` to test repeatability on fresh binary judgments. The default is one swapped pair per sample. With 2–10 repeats, every pair requires two fresh requests. Changed candidate or baseline verdicts, a reused request ID, fixtures or precomputed judgments block repeated calibration. The artifact records the evidence in `repeatStability`. The human sample count stays unchanged.

For `eval:calibrate`, `--annotations` accepts a JSON or JSONL gold review file and `--rubric` accepts a rubric JSON file or inline JSON/text. Without `--allow-fixtures`, it requires live judge credentials (`EVAL_JUDGE_URL`, `EVAL_JUDGE_API_KEY`, `EVAL_JUDGE_MODEL`) and invokes two-order position-swapped judgments; `--allow-fixtures` is strictly for offline fixture demos (`provenance: "fixture-demo"`). It enforces `N >= 50`, `positives >= 20`, `negatives >= 20`, two-order consistency, and `TPR >= 0.90` / `TNR >= 0.90`, writing Rogan–Gladen corrected prevalence and bootstrap 95% CI (over `--predictions` or the validation split) to `--out` (`artifacts/calibration.json`) and exiting non-zero if any gate fails.

For `eval:compare`, `--agent-dir` defaults to the built-in `app/agents/` catalogue, `--baseline` and `--candidate` select variants, `--dataset` accepts JSON or JSONL (defaulting to `app/eval/golden-dataset/core-l1.json`), `--repeat` sets trial count `k` (default `3`), `--provider` selects `replay` (default), `native` or `external`, optional `--calibration` applies Rogan–Gladen L2 correction, and `--fail-on-regression` exits with status `1` whenever candidate `l1PassRate`, `passAllK`, or `reviseRetentionRate` regresses below baseline. `--timeout-ms` sets the whole trial budget (1,000–3,600,000 ms) and, for an external provider without `EXTERNAL_AGENT_TIMEOUT_MS`, the per-call timeout (capped at 1,500,000 ms). Without the flag, `EVAL_TRIAL_TIMEOUT_MS` sets the whole trial budget; otherwise an external run with `EXTERNAL_AGENT_TIMEOUT_MS` derives one from workflow steps and revision rounds, and other runs use 180,000 ms. Optional `--save-db <dataDir>` persists the evaluated baseline and candidate snapshots directly into `<dataDir>/eval-trace.sqlite` (`eval_run_records`), with optional `--baseline-label`, `--candidate-label`, and `--git-ref` metadata; `--single` evaluates only the selected baseline variant and writes a single `eval-run` snapshot. It writes JSON (`--out-json`, default `artifacts/eval-compare.json`) and Markdown (`--out-md`, default `artifacts/eval-compare.md`) reports covering L1 pass rate, multi-turn `/revise` retention, `pass^k` vs `pass@k`, per-case outputs/checks/failures/usage/roleSteps, and the 4D Pareto frontier.

When an external adapter declares `usage.source: "replay-fixture"`, comparison reports and saved runs retain `replay-fixture` provenance, and reports set `syntheticEvidence: true`. This labels deterministic replay evidence; it never represents real-model or real-video evidence. The 4D Pareto calculation follows the same rules for all providers. See the [short video growth pack](../../examples/short-video-growth/README.md) for a deterministic four-role example.

`node scripts/prepare-observability.mjs` verifies the optional external queue. `node --env-file=.env scripts/langfuse-v4-smoke.mjs --resume` resumes a synthetic Langfuse acceptance run from its sanitized checkpoint. `--resume` belongs to this script. Its remote endpoint must be configured independently.

The opt-in live security example is `node --env-file=.env app/scripts/eval-security.mjs --mode live --timeout-ms 480000`. It exercises generated attack cases, not reviewed business gold.


## Acquisition campaigns

See [multi-user acquisition](acquisition-campaign.md) for a runnable example and retry instructions. The campaign accepts `--p0-url` to submit completed journeys to the review service. Without this flag it writes only local evidence. Both the campaign and the diagnostic reviewer accept `--model subq-savant-1.4-free` to require the zero-price route or `--model deepseek-v4.1-flash` for the default model.
