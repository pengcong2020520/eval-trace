# Compare Agent Pack revisions

> **Audience**: Agent builders reviewing a role or skill change<br>
> **Time**: Minutes for replay. Live duration depends on the provider.<br>
> **Prerequisites**: Node.js 24, two declarative Agent Packs and a nonempty case file<br>
> **Result**: A JSON and Markdown report with L1, pass^k and a four-dimension comparison

Test a role or skill change before shipping by running both declarative Agent Packs against the same case file through the shared trial runner. You get JSON and Markdown reports with L1 results, `pass^k` and a four-dimension gate verdict.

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

The comparison uses L1 pass rate as its accuracy proxy unless both `--calibration` and `--rubric` are supplied for an admitted binary judge. It compares four dimensions.

- **Accuracy** (higher)
- **Coverage** (higher)
- **P95 latency** (lower)
- **Cost per valid result** (lower)

Unknown cost makes the four-dimension release gate fail closed. Lower L1 coverage or lower `pass^k` also fails the candidate. Empty datasets and regressions return exit code `1`. Replay results validate the upgrade workflow only and do not establish real model quality or a production A/B result.
