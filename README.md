# Eval Trace

Read an agent’s reply next to the user’s question. Follow a bad answer back to the retrieval, model or tool call that produced it, then turn the mistake into a regression test.

[English](README.md) · [简体中文](README.zh-CN.md)　·　[CI runs](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml) · [Docs checks](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)

![The Traces page shows a question about importing 501 files, an answer in two batches and separate results for rules, judging and stability.](assets/readme/trace.png)

In this simulated example, the old agent suggests six batches. The new one knows the limit changed to **500** and suggests two. Two rules pass, the judge is diagnostic and a single observation leaves stability open.

## Run a local replay

Use Node.js 24 or later. The included replay needs no model key. One Node process serves the console and stores your work in SQLite.

```bash
npm ci
npm start
```

1. Open [Sandbox](http://127.0.0.1:4317/sandbox?lang=en) and sign in with the prefilled local demo administrator.
2. Select **Run sample**. The sample asks for a Chinese specification for bulk imports. Read the outline and choose **Confirm and continue**.
3. Choose **Verify & preview**. Find the limit of `500` and the SHA-256 deduplication rule. Select **Adopt artifact** to record acceptance of the exact file.
4. Open **View trace** on the final step. Read the response, expand a quality check, then open **Spans** to see how the agent produced the file.

The replay uses handwritten events. A fresh run shows unscored layers until you supply evaluation evidence. [Run the offline checks](docs/getting-started/01-zero-key-quickstart.md) or [turn feedback into a test](docs/getting-started/03-first-flywheel-loop.md).

## Use your own agent

In **Traces → Connect app**, create a scoped key and copy a Node.js, Python or curl example. Send OTLP/HTTP JSON or [post a trace directly](docs/reference/ui-and-api-contracts.md#trace-ingestion-and-lookup). Keep the key on your server.

| Question | Where to work |
| --- | --- |
| What did the agent retrieve and use? | [Traces](docs/guides/use-the-consoles.md) shows the conversation, timing, retrieved documents and individual calls. |
| Can we catch this mistake next time? | [Review & Align](docs/guides/prepare-human-review.md) records independent verdicts. [Datasets](docs/reference/evaluation-api.md#save-a-case) checks a correction against the old answer and freezes the case. |
| Did the fix help across versions? | [Experiments](docs/reference/evaluation-api.md#run-and-compare) compares matched cases, latency, cost and stability over repeated trials. |
| How much can we trust the judge? | [Judge alignment](docs/guides/calibrate-binary-judge.md) shows where human and model verdicts disagree. |
| Can we increase traffic? | [Rollout](docs/playbook/06-lightweight-rollout-and-ab.md) separates rehearsals from live cohorts, guardrails and recovery checks. |

## Read the evidence

Start with [the evaluation playbook](docs/index.md#evaluation-playbook) for failure analysis, rule tests, judge calibration, repeat trials and A/B testing. [Evidence labels](docs/reference/evaluation-artifacts.md) explain what each run can establish.

See the [documentation map](docs/index.md) for [configuration](docs/reference/env-and-config.md), [commands](docs/reference/cli-commands.md), [agent integrations](docs/guides/external-agent.md) and [troubleshooting](docs/runbooks/troubleshooting.md).

## Contribute

Read [Contributing](CONTRIBUTING.md) and the [security policy](SECURITY.md). Keep credentials and private conversations out of the repository. Code and synthetic fixtures use the [Apache 2.0 license](LICENSE).
