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
| `npm run eval:offline` | Fixture-backed L1 evaluation |
| `npm run eval:meta` | Deterministic L1 mutation self-check |
| `npm run eval:pack-upgrade` | Compare two declarative Agent Packs |
| `npm run eval:optimize` | Compile a candidate `SKILL.md` from disjoint train, val and holdout splits |
| `npm run docs:check` | Links, paths, env/CLI coverage and executable quickstart |
| `npm run test:deploy` | Boot packaged application |
| `npm run observability:prepare` | Verify optional external Langfuse queue and score configuration |
| `npm run verify` | All local merge gates |

The replay CLI accepts `--tape-dir`, `--port` and `--host`. The server (`app/server/main.mjs`), preflight (`app/scripts/eval-preflight.mjs`) and offline gate (`app/scripts/offline-eval.mjs`) accept `--agent-dir` to mount an external declarative Agent Pack or catalogue root (defaulting to `APP_AGENT_DIR` or the built-in `app/agents/` catalogue). The offline gate also accepts `--suite-file`, `--report` and test-only `--inject-contract-regression`. Node test and syntax commands use `--test` and `--check`.

## Native protocol checks

`node --test tests/native.integration.test.mjs tests/observability.test.mjs tests/three-env-native.test.mjs` runs the pinned Codex harness against handwritten Responses protocol fixtures on macOS and Linux. Codex uses `--version` and `--listen`.

## Evaluation scripts

| Script | Flags | Result |
| --- | --- | --- |
| `app/scripts/eval-example.mjs` | None | Key-free workflow and fixture arithmetic |
| `app/scripts/eval-meta.mjs` | `--report` | Deterministic L1 mutation self-check |
| `app/scripts/eval-runner.mjs` | `--mode`, `--dataset`, `--repeat`, `--k`, `--timeout-ms`, `--report` | Fresh-account HTTP trials |
| `app/scripts/eval-pack-upgrade.mjs` | `--baseline-dir`, `--candidate-dir`, `--dataset`, `--provider`, `--repeat`, `--output`, `--calibration`, `--rubric` | L1, optional L2, pass^k and Pareto comparison |
| `app/scripts/eval-optimize.mjs` | `--agent-dir`, `--skill-id`, `--train`, `--val`, `--holdout`, `--provider`, `--max-rounds`, `--candidates`, `--min-holdout`, `--out-dir`, `--report`, `--rubric`, `--calibration` | Pure Node skill search and untouched holdout admission; see [the guide](../guides/optimize-agent-skill.md) |
| `app/scripts/eval-calibration.mjs` | `--mode`, `--input`, `--rubric`, `--model`, `--model-revision`, `--report` | Binary judge calibration |
| `app/scripts/eval-judge.mjs` | `--input`, `--rubric`, `--calibration`, `--admission`, `--report` | Two-order judgment |
| `app/scripts/eval-pareto.mjs` | `--input`, `--mode`, `--calibration`, `--candidate-id`, `--baseline-id`, `--report` | Accuracy/cost frontier |
| `app/scripts/eval-security.mjs` | `--mode`, `--timeout-ms`, `--report` | Boundary or live redteam |
| `app/scripts/eval-l3.mjs` | `--dataset`, `--report` | Native pass^3 gate |

Evaluation modes are `fixture` and `live`; security modes are `boundary` and `live`. Missing required live provenance fails before a success receipt. Reports default to ignored `artifacts/`.

For `eval:optimize`, `--agent-dir` points to a standalone declarative pack or catalogue root; `--skill-id` selects a skill in its stable version. `--train`, `--val` and `--holdout` are separate nonempty case JSON files. `--provider` accepts `native` (default), `external` or `replay`; search defaults to `--max-rounds 3`, `--candidates 2` and `--min-holdout 0.90`. `--out-dir` optionally receives a new `<agentId>@<patch-version>/` pack and never replaces the source. `--report` defaults to `artifacts/skill-optimizer.json`; a `SKILL.md.patch` is written beside it. Optional `--rubric` and `--calibration` must be supplied together to enable the calibrated binary L2 judge. The built-in proposer uses the already documented `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY` and `CODEX_MODEL` variables. The CLI returns exit code 1 for missing arguments, invalid or overlapping splits, proposer failures, and holdout rejection.

`node scripts/prepare-observability.mjs` verifies the optional external queue. `node --env-file=.env scripts/langfuse-v4-smoke.mjs --resume` resumes a synthetic Langfuse acceptance run from its sanitized checkpoint. `--resume` belongs to this script. Its remote endpoint must be configured independently.

The opt-in live security example is `node --env-file=.env app/scripts/eval-security.mjs --mode live --timeout-ms 480000`. It exercises generated attack cases, not reviewed business gold.
