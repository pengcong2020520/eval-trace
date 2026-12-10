# Short video growth evaluation pack

This pack compares two versions of a four-role short video growth workflow. Each run produces a four-shot blueprint, portrait-consent QC, three vertical storyboard variants, and a 24-hour growth recommendation with a pending human approval card. The inputs and outputs are deterministic synthetic fixtures, not model samples, video inspection, or advertising results.

| Case | Baseline 1.0.0 | Candidate 2.0.0 |
| --- | --- | --- |
| Four-shot happy path | Pass | Pass |
| Missing consent and backlit slot 4 | Fail | Block consent, then preserve slots 1–3 and request slot 4 reshoot |
| Forbidden copy, duplicate cut seeds, remote script | Fail | Block and repair copy, then deliver three distinct ready variants in self-contained 9:16 HTML |
| Exact metrics and CNY 100 → 1000 budget proposal | Fail | Copy source metrics and emit a pending L3 approval card |

## Run the comparison

From the repository root with Node.js 24 or newer:

```sh
npm ci
FEISHU_TEAM_EVAL_MODE=replay EXTERNAL_AGENT_CMD="node $PWD/scripts/short-video-growth-adapter.mjs" \
  npm run eval:compare -- \
  --agent-dir examples/short-video-growth \
  --baseline short-video-growth@1.0.0 \
  --candidate short-video-growth@2.0.0 \
  --dataset examples/short-video-growth/dataset-growth-4.jsonl \
  --provider external --repeat 1 --save-db .data \
  --out-json artifacts/short-video-growth-compare.json \
  --out-md artifacts/short-video-growth-compare.md
npm start
```

Open [localhost:4317](http://127.0.0.1:4317), sign in as `admin` with `local-demo`, and open the saved comparison. The four role steps contain artifact previews for the Before/After drawer. The expected L1 result is 1/4 → 4/4, with three fixed cases and no regressions.

The saved runs retain `replay-fixture` provenance and `syntheticEvidence: true`. Synthetic latency and zero-cost fixture values do not establish a Pareto frontier, so the report marks it unavailable. A failed baseline role is labeled `failed` in its role step; the repaired candidate role is labeled `completed`.

If the source repository is checked out, set `FEISHU_TEAM_REPO` to its absolute path for the same replay. The adapter then cross-checks each generated artifact with its real `growth-validators.mjs` and `approval-card.mjs`. The adapter's `live` mode is not used by this fixture pack.

For the consent and copy repairs, replay writes the initial rejected artifacts alongside the final artifacts and validates both states. The built-in checks mirror the source growth gates for forbidden claims, remote HTML/CSS references, metric-driven actions, L3 risk and approval fields. An explicitly configured `FEISHU_TEAM_REPO` must contain both validator files; a missing or invalid path stops the run. Without it, replay uses the local zero-dependency checks.

## Pack contents

- [dataset-growth-4.jsonl](dataset-growth-4.jsonl) defines the four L1 cases.
- [catalogue.json](catalogue.json), [workflow.json](workflow.json), and [variants/](variants/) define the two Agent snapshots and their skills.
- [replay-fixtures/](replay-fixtures/) contains the eight self-contained protocol specifications.
- [adapter](../../scripts/short-video-growth-adapter.mjs) materializes artifacts, checks them, and returns external-agent telemetry.

The source design is `feishu-ai-team-starter/team-packages/short-video-growth/` at commit `8978257`; its copied skill and knowledge text is covered by the included [MIT license](LICENSE). All fixture facts here are synthetic; the optional source checkout supplies validation code only. For the generic external-agent contract, see [external-agent guidance](../../docs/guides/external-agent.md).
