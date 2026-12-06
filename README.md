# Eval Trace

> A reproducible Node.js Agent evaluation workbench: run a task, review its artifact, inspect the trace, and turn feedback into a regression case.

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## What it does

Eval Trace connects authenticated task execution, human review, trace diagnostics, executable evaluation and a durable feedback loop. The included `doc-architect` is a replaceable example; versioned agents declare their own skills in `agent.json`. The default replay uses handwritten protocol fixtures and needs no model key.

```mermaid
flowchart LR
  U[Task and text references] --> W[Workbench: outline → review → artifact]
  W --> D[Diagnostics: traces and feedback]
  D --> E[Evaluation: regression gates and Pareto evidence]
  E --> F[Flywheel: reviewed cases and outbox]
```

With `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY` and `CODEX_MODEL` set, the workbench starts the pinned Codex harness as the current OS user. Each owner gets a separate workspace, while the parent supplies controlled read tools. `APP_PROVIDER=external` connects an existing agent by webhook or CLI. Local state uses built-in SQLite. Replay fixtures are contract evidence, not live model samples or calibrated quality scores.

## What it looks like

| Console view | What you can inspect or do |
| --- | --- |
| Workbench | Sessions, task state, review controls and hashed artifacts in a three-column layout |
| Diagnostics | Timed traces, feedback queue, human annotations and reviewed cases |
| Evaluation | Gate results, admitted Pareto evidence and flywheel/outbox counters |

Text and Markdown references are bound by SHA-256. A task pauses after its outline; confirmation produces a final Markdown artifact. Failed or malformed provider output produces no successful artifact.

## Quick start

Use Node.js 24 or newer in a cloned checkout:

```bash
npm ci
npm start
```

Open [localhost:4317](http://127.0.0.1:4317). Sign in as `alice` with password `local-demo`, upload the included example reference, run the prefilled scenario, review the outline, then confirm it. Unknown replay requests fail with `REPLAY_TAPE_MISSING`; the browser labels the mode **Deterministic replay**.

To verify the repository, run `npm run verify`. For a step-by-step first run, use the [zero-key tutorial](docs/getting-started/01-zero-key-quickstart.md). For a model run, follow the [native runtime guide](docs/guides/native-runtime.md); it uses model quota. To compare role packs or connect your own agent, see the [pack upgrade](docs/guides/upgrade-agent-pack.md) and [external agent](docs/guides/external-agent.md) guides.

## Current evidence and limits

- Offline L1 checks, application security cases and browser journeys run with local fixtures. `npm run verify` covers unit, smoke, end-to-end, offline evaluation, docs and packaged boot.
- Live L2/L3 admission requires human-reviewed calibration, a separate reviewed dataset, bound baseline receipts and complete cost evidence. The shipped templates do not satisfy those gates.
- The current upload and evaluation path accepts text references. Live model execution and optional Langfuse delivery require operator configuration.

## Documentation

| Start here | Purpose |
| --- | --- |
| [Documentation map](docs/index.md) | Find tutorials, guides, architecture and references |
| [Feedback loop](docs/getting-started/03-first-flywheel-loop.md) | Turn a reported issue into a reviewed assertion |
| [Console guide](docs/guides/use-the-consoles.md) | Use the three views |
| [Architecture](docs/concepts/architecture-overview.md) | Understand trust and execution boundaries |
| [Configuration](docs/reference/env-and-config.md) · [CLI](docs/reference/cli-commands.md) | Look up variables and commands |
| [Troubleshooting](docs/runbooks/troubleshooting.md) | Diagnose local and integrated runs |

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for development checks and [SECURITY.md](SECURITY.md) for reporting security issues. Code and synthetic fixtures are under [Apache 2.0](LICENSE).
