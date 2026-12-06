# Commands

Run commands from the repository root with Node.js 24 or later.

| Command | Result |
| --- | --- |
| `npm ci` | Install locked dependencies |
| `npm start` | Start the SQLite-backed replay workbench |
| `npm test` | Run Node contract tests |
| `npm run smoke` | Boot and finish one HTTP workflow |
| `npm run test:http` | Feedback-to-regression HTTP journey |
| `npm run test:browser` | Desktop and mobile browser journeys |
| `npm run eval:preflight` | Check live artifact admission without network calls |
| `npm run eval:offline` | Fixture-backed L1 evaluation |
| `npm run eval:meta` | Deterministic L1 mutation self-check |
| `npm run docs:check` | Links, paths, env/CLI coverage and executable quickstart |
| `npm run test:deploy` | Boot packaged application |
| `npm run test:gateway` | Go protocol, streaming and bounds tests |
| `npm run gateway:start` | Start authenticated Go egress service |
| `npm run gateway:smoke` | Run one paid live Go model probe |
| `npm run observability:prepare` | Verify optional external Langfuse queue and score configuration |
| `npm run verify` | All local merge gates |

The replay CLI accepts `--tape-dir`, `--port` and `--host`. The server (`app/server/main.mjs`), preflight (`app/scripts/eval-preflight.mjs`) and offline gate (`app/scripts/offline-eval.mjs`) accept `--agent-dir` to mount an external declarative Agent Pack or catalogue root (defaulting to `APP_AGENT_DIR` or the built-in `app/agents/` catalogue). The offline gate also accepts `--suite-file`, `--report` and test-only `--inject-contract-regression`. Node test and syntax commands use `--test` and `--check`.

## Native and user operations

`node --test tests/native.integration.test.mjs tests/observability.test.mjs` runs handwritten native protocol fixtures. `node scripts/runtime-docker.mjs` builds only `tests/fixtures/native.Dockerfile` and checks Linux UID/file/network boundaries in an isolated test image. Docker's `--internal`, `--rm`, `--network`, `--security-opt`, `--read-only`, `--tmpfs`, `--cap-drop` and `--cap-add` are test-harness flags. Native Codex itself uses `--version` and `--listen`.

`node scripts/runtime-user.mjs --username alice --role user` reads a protected password from stdin. `--username` selects the account and `--role` accepts `user` or `admin`. `--data-dir` selects another application directory; `--replace` rotates an account without changing its user ID and revokes its old tokens.

Go commands use Node's `--env-file-if-exists=.env` or explicit `--env-file`. The live gateway probe writes a sanitized receipt under `artifacts/`.

## Evaluation scripts

| Script | Flags | Result |
| --- | --- | --- |
| `app/scripts/eval-example.mjs` | None | Key-free workflow and fixture arithmetic |
| `app/scripts/eval-meta.mjs` | `--report` | Deterministic L1 mutation self-check |
| `app/scripts/eval-runner.mjs` | `--mode`, `--dataset`, `--repeat`, `--k`, `--timeout-ms`, `--report` | Fixed-slot HTTP trials |
| `app/scripts/eval-calibration.mjs` | `--mode`, `--input`, `--rubric`, `--model`, `--model-revision`, `--report` | Binary judge calibration |
| `app/scripts/eval-judge.mjs` | `--input`, `--rubric`, `--calibration`, `--admission`, `--report` | Two-order judgment |
| `app/scripts/eval-pareto.mjs` | `--input`, `--mode`, `--calibration`, `--candidate-id`, `--baseline-id`, `--report` | Accuracy/cost frontier |
| `app/scripts/eval-security.mjs` | `--mode`, `--timeout-ms`, `--report` | Boundary or live redteam |
| `app/scripts/eval-l3.mjs` | `--dataset`, `--report` | Native pass^3 gate |

Evaluation modes are `fixture` and `live`; security modes are `boundary` and `live`. Missing required live provenance fails before a success receipt. Reports default to ignored `artifacts/`.

`node scripts/prepare-observability.mjs` verifies the optional external queue. `node --env-file=.env scripts/langfuse-v4-smoke.mjs --resume` resumes a synthetic Langfuse acceptance run from its sanitized checkpoint. `--resume` belongs to this script. Its remote endpoint must be configured independently.

The opt-in live security example is `node --env-file=.env app/scripts/eval-security.mjs --mode live --timeout-ms 480000`. It exercises generated attack cases, not reviewed business gold. `node --env-file=.env scripts/native-go-smoke.mjs` is a separate paid native probe.
