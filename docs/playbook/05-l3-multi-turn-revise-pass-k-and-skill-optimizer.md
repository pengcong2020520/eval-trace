# 5. L3 multi-turn revisions, pass^k, Pareto, and skill optimization

Test whether an Agent Pack holds up across multi-turn revisions and repeated fresh trials, then optimize its skill instructions without leaking holdout data. This chapter covers `app/eval/revise-simulator.mjs`, `app/eval/runner.mjs`, `app/scripts/eval-compare.mjs`, `app/eval/metrics.mjs`, and `app/eval/skill-optimizer.mjs`.

## Exercise the revision boundary

Add ordered critiques and required retained facts to a case definition.

```json
{
  "id": "retain-limit",
  "prompt": "Draft a rollout specification.",
  "revisions": ["Add a rollback trigger.", "Shorten the design section."],
  "mustRetainAcrossRevisions": ["SHA-256", "rollback trigger"],
  "l1Assertions": {"expectedStatus":"completed","mustInclude":["SHA-256"]}
}
```

In scripted mode, the harness sends each critique through the real `/tasks/revise` route and then confirms. In LLM mode, it inspects each draft and either emits a concise follow-up critique or confirms. Both modes cap revisions at ten turns and each note at 2,000 characters. Programmatic callers can inject `reviseSimulator`, while the CLI dataset accepts `revisions`, `reviseSimulator`, and retention fields.

F4 retention verifies that every required literal survives in the final artifacts and reply. The `seenInDraftThenDropped` field records facts that appeared in an intermediate draft and disappeared later. Any retention miss fails the trial with `F4_CROSS_TURN_STATE_LOSS`, even when every other L1 check passes.

## Measure repeated reliability with pass^k

Compare candidate and baseline versions across identical cases with repeated fresh trials.

```bash
npm run eval:compare -- --agent-dir ./my-catalogue --baseline my-agent@1.0.0 --candidate my-agent@1.1.0 --dataset cases.json --repeat 3 --provider native --out-json artifacts/compare.json --out-md artifacts/compare.md
```

For `c` passes across `n` trials, compute the reliability metrics.

```text
passHatK = C(c,k) / C(n,k) = product(i=0..k-1) (c-i)/(n-i), or 0 when c < k
```

The comparison sets `k=repeat`. Per case, `passAllK` equals `1` only when every trial passes, and `passAtK` equals `1` when at least one trial passes. One lucky demo can inflate `pass@k`. `pass^k` exposes unreliable delivery.

Each trial runs in a fresh account, workspace, session, and execution to isolate state. Backend sampling independence remains an operator assumption. Repeating a replay tape plays back recorded output and does not test model stability.

## Compare four dimensions together

The 4D Pareto frontier balances quality, consistency, speed, and cost.

| Dimension | Preferred direction |
| --- | --- |
| Accuracy | Higher |
| Coverage (`pass^k`) | Higher |
| p95 latency | Lower |
| Cost per valid result | Lower |

One candidate is dominated only when another candidate matches or beats it on every dimension and strictly improves on at least one. Missing latency, cost, currency, or required live calibration leaves the frontier unavailable and blocks declaring a winner.

Without `--calibration`, accuracy equals the L1 pass rate. With valid live calibration and judge configuration, both arms undergo two-order judging and Rogan–Gladen correction supplies accuracy. Fixture-calibrated projections keep their fixture labels and do not serve as live-model judgments.

## Optimize a skill without holdout leakage

Prepare nonempty, disjoint `train.json`, `val.json`, and `holdout.json` splits. The optimizer rejects duplicate IDs as well as duplicate normalized prompt or attachment content across splits.

1. Score the original `SKILL.md` on train and validation.
2. Give the proposer only train failures and passing train demonstrations.
3. Select candidates by validation score, breaking ties toward shorter skill text.
4. Reveal holdout only after choosing a winner.
5. Require the holdout score to reach at least `--min-holdout` (default `0.90`) and equal or beat the baseline.

Run the optimizer from Node.js.

```bash
npm run eval:optimize -- --agent-dir ./my-pack --skill-id spec-writer --train train.json --val val.json --holdout holdout.json --provider native --max-rounds 3 --candidates 2 --out-dir ./compiled-packs --report artifacts/optimizer.json
```

> [!NOTE]
> The optimizer runs as pure Node.js orchestration and never modifies the original source pack.

L1 remains a hard gate on every run. Passing `--rubric` together with `--calibration` adds an admitted binary L2 judge. Even on rejection, receipts and `SKILL.md.patch` remain available for inspection. When a changed skill passes admission, the optimizer can export a new patch-version pack. Move to [chapter 6](06-lightweight-rollout-and-ab.md) only after offline and live evaluations support the candidate.
