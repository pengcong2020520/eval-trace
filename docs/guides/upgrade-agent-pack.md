# Compare Agent Pack revisions

> **Audience**: Agent builders reviewing a role or skill change<br>
> **Time**: Minutes for replay; live duration depends on the provider<br>
> **Prerequisites**: Node.js 24, two declarative Agent Packs and a nonempty case file<br>
> **Result**: A JSON and Markdown report with L1, pass^k and a four-dimension comparison

Run both packs against the same cases through the shared trial runner:

```bash
npm run eval:pack-upgrade -- --baseline-dir ./packs/baseline --candidate-dir ./packs/candidate --dataset ./cases.json --repeat 3 --output artifacts/pack-upgrade.json
```

The default `--provider replay` uses handwritten protocol tapes. For real Codex trials, pass `--provider native` and set `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY`, `CODEX_MODEL` and complete model rates. For an existing agent, pass `--provider external` and set `EXTERNAL_AGENT_URL` or `EXTERNAL_AGENT_CMD`. Each trial gets a fresh account, workspace and session. The report labels fixture, live-model or external-agent evidence and records `passHatK` for repeated trials.

The comparison uses L1 pass rate as its accuracy proxy unless `--calibration` and `--rubric` are both supplied for an admitted binary judge. It compares accuracy and coverage (higher), P95 latency and cost per valid result (lower). If cost is unknown, the four-dimension release gate fails closed. A candidate with lower L1 coverage or pass^k also fails. Empty datasets and regressions return exit code 1. Replay results validate the upgrade workflow, not real model quality or a production A/B result.
