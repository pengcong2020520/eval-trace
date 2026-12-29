# Compare Agent Pack revisions

> **Audience**: Agent builders reviewing a role or skill change<br>
> **Time**: Minutes for replay. Live duration depends on the provider.<br>
> **Prerequisites**: Node.js 24, two declarative Agent Packs and a nonempty case file<br>
> **Result**: JSON and Markdown reports with L1 coverage, pass^k and the status of the four-dimensional gate

Test a role or skill change by running both declarative Agent Packs against the same case file. The default command runs an offline replay.

```bash
npm run eval:pack-upgrade -- --baseline-dir ./packs/baseline --candidate-dir ./packs/candidate --dataset ./cases.json --repeat 3 --output artifacts/pack-upgrade.json
```

## Choose an execution provider

| Flag | Evidence source | Required configuration |
| --- | --- | --- |
| `--provider replay` (default) | Handwritten protocol tapes | Included replay tapes only |
| `--provider native` | Real Codex trials | `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY`, `CODEX_MODEL` and complete model rates |
| `--provider external` | Existing agent | `EXTERNAL_AGENT_URL` or `EXTERNAL_AGENT_CMD` |

Each trial runs in a fresh account, workspace and session. The report labels fixture, live-model or external-agent evidence and records `passHatK` for repeated trials.

## Read the gate verdict

Start with `l1Gate`. It checks whether L1 assertion coverage or `pass^k` fell. Without a calibrated judge, both packs have `accuracy: null`, the report shows no Pareto ranking, and `gate.available` and `gate.passed` are both false.

For a four-dimensional comparison, supply both `--calibration` and `--rubric` and configure the [calibrated binary judge](../playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md). The judge must score each output pair in both orders. The comparison favors higher corrected accuracy and L1 coverage, lower P95 latency and lower cost per valid result.

For automation, check `gate.passed` in the JSON report. Replay exits with `0` when only the judge is absent and the L1 checks pass. Native and external runs exit with `1` when the judge is absent. Missing cost or latency, an empty dataset or a regression also returns `1`. Replay validates the workflow only and cannot establish live model quality or a production A/B result.
