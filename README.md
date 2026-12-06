# Eval Trace

> A lightweight, zero-bloat Agent engineering and evaluation flywheel: pure Node.js, durable SQLite, executable gates, and honest evidence.

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## One repository, two ways to learn and ship

Eval Trace is both an interactive textbook for a six-step evaluation method and a drop-in CLI/Web harness for upgrading real declarative Agent Packs. It connects authenticated execution, human review, trace diagnosis, deterministic L1 checks, calibrated L2 judging, repeated L3 trials, skill optimization, and lightweight rollout analysis.

The runtime requires Node.js 24 or newer and built-in `node:sqlite`. All application facts live in one `eval-trace.sqlite` file; there is no PostgreSQL server, Python evaluation stack, container runtime, or mandatory hosted observability service.

| Console | Work |
| --- | --- |
| Workbench | Run a declared workflow, revise or confirm it, inspect hash-bound artifacts |
| Diagnostics | Inspect traces and feedback, triage anomalies, create reviewed cases |
| Evaluation | Run L1/security gates and inspect admitted live-model and Pareto evidence |

## Zero-config, $0 start

```bash
npm ci
npm start
```

Open [localhost:4317](http://127.0.0.1:4317) and sign in as `alice` with `local-demo`. The default is **Deterministic replay**: no environment variables, model key, or model spend. Unknown semantic requests fail with `REPLAY_TAPE_MISSING` instead of borrowing a response.

Run the complete local gate suite with:

```bash
npm run verify
```

This covers syntax, unit, smoke, HTTP and browser end-to-end tests, offline evaluation, evaluator mutation tests, documentation, and packaged startup. See the [zero-key tutorial](docs/getting-started/01-zero-key-quickstart.md) for a guided first loop.

## Live Codex with three variables

Native mode works on macOS and Linux with a compatible authenticated OpenAI Responses gateway:

```bash
export AGENT_GATEWAY_URL=https://gateway.example/v1
export AGENT_GATEWAY_KEY=your-gateway-key
export CODEX_MODEL=your-model-id
npm start
```

The pinned Codex harness runs as the current OS user in a read-only sandbox. A short-lived loopback Gateway Tap keeps the real key in the parent, binds requests to the active turn, and records five practical request-composition groups plus TTFT, elapsed time, cache, and reasoning usage. Owner workspaces and execution remain separate. See the [native runtime guide](docs/guides/native-runtime.md).

## Architecture and the six-step closed loop

```mermaid
flowchart LR
  A[1. Error analysis] --> B[2. Context and trace diagnosis]
  B --> C[3. L1 code gates]
  C --> D[4. Calibrated L2 judge]
  D --> E[5. L3 reliability and optimization]
  E --> F[6. Canary, Shadow and A/B]
  F --> A
```

The mounted Agent Pack supplies `role.md`, a 1–10 step `workflow`, and declared `SKILL.md` files; text references arrive as immutable, SHA-256-bound attachments. The server—not a request-supplied owner ID—controls identity, variants, artifacts, and evaluation admission.

| Playbook chapter | Engineering decision |
| --- | --- |
| [1. Error analysis and saturation](docs/playbook/01-error-analysis-and-saturation.md) | Separate known failures from human review; know when taxonomy learning stops |
| [2. Context and trace diagnosis](docs/playbook/02-four-layer-context-and-trace-diagnosis.md) | Find context bloat and attribute TTFT or tail latency |
| [3. L1 gates, TDD and mutation meta-eval](docs/playbook/03-l1-code-gates-tdd-and-mutation-meta-eval.md) | Turn badcases into executable assertions and test the evaluator |
| [4. Binary judging and calibration](docs/playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md) | Measure judge error and correct observed prevalence |
| [5. Multi-turn reliability and optimization](docs/playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md) | Catch state loss, measure repeated success, compare four dimensions |
| [6. Lightweight rollout and A/B](docs/playbook/06-lightweight-rollout-and-ab.md) | Roll out with sticky cohorts, automatic guardrails, and user-level evidence |

## Bring your own agent or role pack

Mount a standalone pack or versioned catalogue with `--agent-dir` or `APP_AGENT_DIR`. Use `--provider native` for Codex, `--provider external` for an existing HTTPS/loopback webhook or JSON-lines CLI, or `--provider replay` for protocol work. Then compare baseline and candidate versions on the same isolated cases.

The [30-minute BYO-Agent and Role-Pack upgrade guide](docs/guides/byo-agent-and-pack-upgrade.md) gives the exact pack, transport, dataset, and `npm run eval:pack-upgrade` workflow. Progressive settings are in [Environment and configuration](docs/reference/env-and-config.md); every CLI flag is in [Commands](docs/reference/cli-commands.md).

## Evidence honesty is a hard boundary

| Label | What it proves | What it does not prove |
| --- | --- | --- |
| `replay-fixture`, `fixture`, `handwritten-protocol-fixture` | Deterministic protocol and assertion behavior | Live model quality or independent repeated trials |
| `fixture-analysis-only` | A/B arithmetic on supplied or synthetic tasks | Production significance or promotion eligibility |
| `live-model` | Actual configured model requests with retained provenance | Calibration or release quality by itself |
| `live-calibrated` | A judge passed reviewed sample, class, consistency, TPR/TNR, and identity gates | Unbounded accuracy on new rubrics or model revisions |

Fixtures are not live samples. Synthetic statistics are not calibrated judges or production A/B results. Missing cost, provenance, calibration, or comparable baselines fails closed rather than becoming zero or green.

## Documentation and verification map

Start with the [documentation map](docs/index.md), [console guide](docs/guides/use-the-consoles.md), and [architecture overview](docs/concepts/architecture-overview.md). Use [evaluation gates](docs/guides/run-evaluation-gates.md), [judge calibration](docs/guides/calibrate-binary-judge.md), and [skill optimization](docs/guides/optimize-agent-skill.md) for deeper operating procedures. Diagnose integration failures with the [troubleshooting runbook](docs/runbooks/troubleshooting.md).

Before submitting a change, run `npm run docs:check` and `npm run verify`. Reports default to ignored `artifacts/`; never commit gateway credentials, `.env` files, trace secrets, or reviewed private content.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for development checks and [SECURITY.md](SECURITY.md) for reporting security issues. Code and synthetic fixtures are under [Apache 2.0](LICENSE).
