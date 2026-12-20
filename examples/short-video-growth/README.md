# Short video growth evaluation pack

Run a local replay comparison between Baseline 1.0.0 and Candidate 2.0.0 across a four-role short video growth workflow and inspect the Before/After artifact drawer at 1/4 → 4/4. Each run produces a four-shot blueprint, portrait-consent QC, three vertical storyboard variants, and a 24-hour growth recommendation with a pending human approval card.

> [!NOTE]
> The inputs and outputs are deterministic synthetic fixtures, without model samples, video inspection, or advertising results. Saved runs retain `replay-fixture` provenance and the report sets `syntheticEvidence: true`.

## Comparison cases

| Case | Baseline 1.0.0 | Candidate 2.0.0 |
| --- | --- | --- |
| Four-shot happy path | Pass | Pass |
| Missing consent and backlit slot 4 | Fail | Block consent, then preserve slots 1–3 and request slot 4 reshoot |
| Forbidden copy, duplicate cut seeds, remote script | Fail | Block and repair copy, then deliver three distinct ready variants in self-contained 9:16 HTML |
| Exact metrics and CNY 100 → 1000 budget proposal | Fail | Copy source metrics and emit a pending L3 approval card |

## Run the comparison

From the repository root with Node.js 24 or newer.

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

1. Open [localhost:4317](http://127.0.0.1:4317).
2. Sign in as `admin` with `local-demo`.
3. Open the saved comparison and inspect the four role steps, which contain artifact previews for the Before/After drawer.

The expected L1 result is 1/4 → 4/4, with three fixed cases and no regressions. A failed baseline role is labeled `failed` in its role step, and the repaired candidate role is labeled `completed`. These are deterministic replay fixtures, never real-model or real-video evidence.

### Optional source validator cross-check

Without external configuration, replay uses local zero-dependency checks mirroring the source growth gates for forbidden claims, remote HTML/CSS references, metric-driven actions, L3 risk and approval fields. For the consent and copy repairs, replay writes the initial rejected artifacts alongside the final artifacts and validates both states.

If the source repository is checked out, set `FEISHU_TEAM_REPO` to its absolute path for the same replay. The adapter cross-checks each generated artifact with its real `growth-validators.mjs` and `approval-card.mjs`. An explicitly configured `FEISHU_TEAM_REPO` must contain both validator files, and a missing or invalid path stops the run. The adapter's `live` mode is not used by this fixture pack.

## Pack contents

- [dataset-growth-4.jsonl](dataset-growth-4.jsonl) defines the four L1 cases.
- [catalogue.json](catalogue.json), [workflow.json](workflow.json), and [variants/](variants/) define the two Agent snapshots and their skills.
- [replay-fixtures/](replay-fixtures/) contains the eight self-contained protocol specifications.
- [adapter](../../scripts/short-video-growth-adapter.mjs) materializes artifacts, checks them, and returns external-agent telemetry.

## Provenance and next steps

The source design is `feishu-ai-team-starter/team-packages/short-video-growth/` at commit `8978257`, and its copied skill and knowledge text is covered by the included [MIT license](LICENSE). All fixture facts here are synthetic, while the optional source checkout supplies validation code only. For the generic external-agent contract, see [external-agent guidance](../../docs/guides/external-agent.md).
