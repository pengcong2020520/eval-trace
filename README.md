# Eval Trace

Find the step where an agent went wrong. Review the conversation and turn a confirmed failure into a regression test.

[English](README.md) · [简体中文](README.zh-CN.md)　·　[CI runs](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml) · [Docs checks](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)

<img src="./assets/readme/trace.svg" width="100%" alt="Eval Trace replays a batch export. After confirmation, a regression check accepts a limit of 500 and catches a change to 100.">

The [batch export example](docs/getting-started/03-first-flywheel-loop.md) checks that the specification keeps a limit of **500**. Change it to **100** and the test fails. The entire example runs locally without a model key.

## Run your first replay

From a checkout with Node.js 24 or later, install the locked dependencies and start the app. Node's built-in SQLite stores your work locally.

```bash
npm ci
npm start
```

1. Open [the workbench](http://127.0.0.1:4317) and sign in as `alice` with `local-demo`.
2. Run the prefilled task. Read the outline when the task pauses, then confirm it. Open the resulting file and find the batch limit.
3. Choose **Report a problem** to send the step for review. Sign out, open [blind review](http://127.0.0.1:4317/review) and use the local demo administrator. [Review a response](docs/guides/prepare-human-review.md) before looking at diagnostic scores.

Replay uses handwritten protocol examples. If a changed request returns `REPLAY_TAPE_MISSING`, restore the example or connect [a live model](docs/guides/native-runtime.md). See the [zero-key tutorial](docs/getting-started/01-zero-key-quickstart.md) for the expected output.

## What you can do

| Task | Where to start |
| --- | --- |
| Trace model calls, tools and latency | [Diagnostics](docs/guides/use-the-consoles.md) |
| Route eight simulated users through a course sales agent | [Acquisition walkthrough in Chinese](docs/reference/acquisition-campaign.md) |
| Verify assertions and run security checks | [Evaluation gates](docs/guides/run-evaluation-gates.md) |
| Compare a judge with independent human decisions | [Calibration guide](docs/guides/calibrate-binary-judge.md) |
| Compare agent versions and improve one skill | [Bring your own agent](docs/guides/byo-agent-and-pack-upgrade.md) · [Optimize a skill](docs/guides/optimize-agent-skill.md) |

## How to read results

Replay checks the workflow. Live runs record actual model calls. A calibrated judge also needs independent human labels, a fixed rubric and verified model identity. [Evidence labels](docs/reference/evaluation-artifacts.md) explain which conclusions each result supports.

## Six-step evaluation playbook

| Chapter | Engineering decision |
| --- | --- |
| [1. Error analysis and saturation](docs/playbook/01-error-analysis-and-saturation.md) | Separate known failures from human review and decide when new labels stop adding information |
| [2. Context and trace diagnosis](docs/playbook/02-four-layer-context-and-trace-diagnosis.md) | Find context bloat and attribute TTFT or tail latency |
| [3. L1 gates, TDD and mutation meta-eval](docs/playbook/03-l1-code-gates-tdd-and-mutation-meta-eval.md) | Turn failures into executable assertions and test the evaluator |
| [4. Binary judging and calibration](docs/playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md) | Measure judge error and correct observed prevalence |
| [5. Multi-turn reliability and optimization](docs/playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md) | Catch state loss, measure repeated success, and compare four dimensions |
| [6. Lightweight rollout and A/B](docs/playbook/06-lightweight-rollout-and-ab.md) | Check cohort assignment and interpret user-level evidence |

## Go deeper

- Browse the full [documentation map](docs/index.md) for concepts, guides, and references.
- Look up progressive settings in [Environment and configuration](docs/reference/env-and-config.md) and every flag in [Commands](docs/reference/cli-commands.md).
- Diagnose integration failures with the [troubleshooting runbook](docs/runbooks/troubleshooting.md).

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for development expectations and [SECURITY.md](SECURITY.md) for reporting security issues. Never commit gateway credentials, `.env` files, trace secrets, or reviewed private content. Code and synthetic fixtures are under [Apache 2.0](LICENSE).
