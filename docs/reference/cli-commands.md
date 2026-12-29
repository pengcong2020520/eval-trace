# Commands

Run these commands from the repository root with Node.js 24 or later to launch local replay, export verified review datasets, run native protocol checks, and evaluate or optimize agents. Evaluation and export outputs default to ignored `artifacts/`.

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

**Console snapshots.** In **Datasets**, select the published snapshot and choose **Run experiment**. API clients can [run the same version](evaluation-api.md#run-and-compare) with its `versionId`. Console JSON and JSONL exports carry case data but omit the server's review decisions. Both `eval:dataset` and `eval:compare` stop before converting these files. Renaming fields or extracting the final message can lose conversation history and cannot establish who reviewed a case.

**v0.2 case archives.** Send an authenticated administrator request to [`POST /admin/dataset/export`](platform-console-api.md#reviewed-datasets) with target `all` and save the result as `artifacts/reviews.json`. With at least one L1 case that has a matching replay tape, run the commands below.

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

To see results in a running local console, pass the same data directory the server uses. Try `npm run eval:offline -- --save-db .data` for a key-free replay. The offline suite, runner, compare, pack upgrade, optimizer and calibrator accept `--save-db <directory>`. Each trial gets a [trace](evaluation-api.md). The optimizer stores the two holdout arms. Calibration saves a separate report. Omitting the flag keeps the file-only workflow.

| Script | Flags | Result |
| --- | --- | --- |
| `app/scripts/eval-example.mjs` | None | Key-free workflow and fixture arithmetic |
| `app/scripts/eval-meta.mjs` | `--report` | Deterministic L1 mutation self-check |
| `scripts/assess-conversations.mjs` | Trusted profile path and a batch on stdin | [Offline conversation evidence](request-traces.md#score-recorded-conversations) |
| `app/scripts/eval-runner.mjs` | `--mode`, `--dataset`, `--repeat`, `--k`, `--timeout-ms`, `--report` | Fresh-account HTTP trials |
| `app/scripts/eval-pack-upgrade.mjs` | `--baseline-dir`, `--candidate-dir`, `--dataset`, `--provider`, `--repeat`, `--output`, `--calibration`, `--rubric` | L1, optional L2, pass^k and Pareto comparison |
| `app/scripts/eval-dataset.mjs` | `--input`, `--target`, `--dataset-version`, `--out-dir`, `--split-ratios`, `--seed`, `--min-per-split`, `--validate-only`, `--verify` | Versioned datasets and manifest verification |
| `app/scripts/eval-optimize.mjs` | `--agent-dir`, `--skill-id`, `--train`, `--val`, `--holdout`, `--provider`, `--max-rounds`, `--candidates`, `--min-holdout`, `--out-dir`, `--report`, `--rubric`, `--calibration` | Pure Node skill search and untouched holdout admission; see [the guide](../guides/optimize-agent-skill.md) |
| `app/scripts/eval-calibrate.mjs` | `--annotations`, `--rubric`, `--out`, `--predictions`, `--allow-fixtures` | One-command two-order judge calibration with Rogan–Gladen CI |
| `app/scripts/eval-compare.mjs` | `--agent-dir`, `--baseline`, `--candidate`, `--dataset`, `--repeat`, `--calibration`, `--out-json`, `--out-md`, `--provider`, `--timeout-ms`, `--fail-on-regression`, `--save-db`, `--baseline-label`, `--candidate-label`, `--git-ref`, `--single` | Variant comparison with `pass^k` / `pass@k`, multi-turn `/revise` retention, 4D Pareto and optional SQLite persistence |
| `app/scripts/eval-judge.mjs` | `--input`, `--rubric`, `--calibration`, `--admission`, `--report` | Two-order judgment |
| `app/scripts/eval-pareto.mjs` | `--input`, `--mode`, `--calibration`, `--candidate-id`, `--baseline-id`, `--report` | Accuracy/cost frontier |
| `app/scripts/eval-security.mjs` | `--mode`, `--timeout-ms`, `--report` | Boundary or live redteam |
| `app/scripts/eval-l3.mjs` | `--dataset`, `--repeat`, `--report` | Native pass^k gate using the planned trial count |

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

`eval:compare` writes JSON and Markdown reports covering L1 pass rate, multi-turn `/revise` retention, `pass^k` vs `pass@k`, and per-case outputs, checks, failures, usage and role steps.

| Flag | Default or values | Purpose |
| --- | --- | --- |
| `--agent-dir` | `app/agents/` | Built-in catalogue or custom pack root |
| `--baseline`, `--candidate` | Variant selectors | Selects baseline and candidate variants |
| `--single` | Off | Evaluates only the selected baseline variant and writes a single `eval-run` snapshot |
| `--dataset` | Selected pack’s `l1Suite`, or the built-in suite for the default replay | JSON or JSONL. Supply a dataset when the selected pack has no suite. |
| `--repeat` | `3` | Trial count `k` |
| `--provider` | `replay` (default), `native`, `external` | Execution provider |
| `--calibration` | Optional | Use a validated live calibration for Rogan–Gladen correction after a configured judge scores each output pair in both orders |
| `--fail-on-regression` | Off | Exits with status `1` whenever candidate `l1PassRate`, `passAllK`, or `reviseRetentionRate` regresses below baseline |
| `--timeout-ms` | `1,000`–`3,600,000` ms | Whole trial budget. Also sets the per-call timeout (capped at `1,500,000` ms) for an external provider without `EXTERNAL_AGENT_TIMEOUT_MS` |
| `--save-db <dataDir>` | Optional | Persists evaluated baseline and candidate snapshots directly into `<dataDir>/eval-trace.sqlite` (`eval_run_records`) |
| `--baseline-label`, `--candidate-label`, `--git-ref` | Optional | Metadata saved with `--save-db` |
| `--out-json` | `artifacts/eval-compare.json` | JSON report output path |
| `--out-md` | `artifacts/eval-compare.md` | Markdown report output path |

Without `--timeout-ms`, `EVAL_TRIAL_TIMEOUT_MS` sets the whole trial budget. Otherwise an external run with `EXTERNAL_AGENT_TIMEOUT_MS` derives one from workflow steps and revision rounds, and other runs use 180,000 ms.

> [!IMPORTANT]
> When an external adapter declares `usage.source: "replay-fixture"`, comparison reports and saved runs retain `replay-fixture` provenance, and reports set `syntheticEvidence: true`. This labels deterministic replay evidence and never represents live model evidence.

The 4D Pareto frontier requires measured L2 accuracy, coverage, latency and comparable cost. Without a configured judge and valid live calibration, the report keeps the rule results, sets `l2.available` and `pareto.available` to `false`, leaves accuracy empty and omits the L2 delta. Fixture calibration alone supplies no judgments. Invalid live evidence or a failed judge call still stops the comparison.

See the [short video growth pack](../../examples/short-video-growth/README.md) for a deterministic four-role example.

### Verify observability and live security

- `node scripts/prepare-observability.mjs` verifies the optional external queue.
- `node --env-file=.env scripts/langfuse-v4-smoke.mjs --resume` resumes a synthetic Langfuse acceptance run from its sanitized checkpoint. `--resume` belongs to this script. Its remote endpoint must be configured independently.
- The live security command also accepts `--plan`. Select a trusted JSON file with `--plan plan.json` or [`EVAL_SECURITY_PLAN`](env-and-config.md). Include the target task in `prompt` and the fields shown in the [template](../../app/eval/fixtures/redteam.json). The CLI flag takes precedence. Missing plans stop before any request.
- `--plan example` explicitly selects the bundled document task. The report identifies it as `bundled-example` and reports the generated case count. The local boundary check uses a disposable application.
