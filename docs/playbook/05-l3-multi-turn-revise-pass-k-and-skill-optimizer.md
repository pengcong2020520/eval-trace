# 5. L3 multi-turn revisions, pass^k, Pareto, and skill optimization

Goal: test whether an Agent Pack remains correct across revisions and repeated fresh trials, then improve it without holdout leakage. Implementations: `app/eval/revise-simulator.mjs`, `app/eval/runner.mjs`, `app/scripts/eval-compare.mjs`, `app/eval/metrics.mjs`, and `app/eval/skill-optimizer.mjs`.

## Exercise the revision boundary

Add ordered critiques and required retained facts to a case:

```json
{
  "id": "retain-limit",
  "prompt": "Draft a rollout specification.",
  "revisions": ["Add a rollback trigger.", "Shorten the design section."],
  "mustRetainAcrossRevisions": ["SHA-256", "rollback trigger"],
  "l1Assertions": {"expectedStatus":"completed","mustInclude":["SHA-256"]}
}
```

Scripted mode emits each critique through the real `/tasks/revise` route, then confirms. LLM mode inspects each draft and either returns a concise next critique or confirms; both modes cap revisions at ten and each note at 2,000 characters. Programmatic callers inject `reviseSimulator`; the CLI dataset supports `revisions`, `reviseSimulator`, and retention fields.

F4 retention checks that every required literal survives in final artifacts/reply. `seenInDraftThenDropped` identifies facts present in an intermediate draft but lost later. A retention miss fails the trial with `F4_CROSS_TURN_STATE_LOSS` even when other L1 checks pass.

## Distinguish repeated reliability from one lucky success

Compare versions on the same cases:

```bash
npm run eval:compare -- --agent-dir ./my-catalogue --baseline my-agent@1.0.0 --candidate my-agent@1.1.0 --dataset cases.json --repeat 3 --provider native --out-json artifacts/compare.json --out-md artifacts/compare.md
```

For `c` passes in `n` trials:

```text
passHatK = C(c,k) / C(n,k) = product(i=0..k-1) (c-i)/(n-i), or 0 when c < k
```

The comparison sets `k=repeat`. Per case, `passAllK` is 1 only when all trials pass, while `passAtK` is 1 when at least one passes. A single successful demo can make `pass@k` look good while `pass^k` exposes unreliable delivery. Fresh accounts, workspaces, sessions, and executions isolate trials; backend sampling independence remains an operator assumption. Repeating a replay tape is not a model-stability experiment.

## Compare four dimensions, not accuracy alone

The 4D frontier uses higher accuracy and coverage (`pass^k`), and lower p95 latency and cost per valid result. A candidate is dominated only when another is no worse on every dimension and strictly better on at least one. Missing latency, cost, currency, or required live calibration makes the frontier unavailable rather than declaring a winner.

Without `--calibration`, accuracy is L1 pass rate. With a valid live calibration and judge configuration, both arms are judged in two orders and Rogan–Gladen correction supplies accuracy. Fixture-calibrated projections remain labeled as such and are not live-model judgments.

## Optimize a skill without leaking holdout

Prepare nonempty disjoint `train.json`, `val.json`, and `holdout.json`. The optimizer rejects duplicate IDs and duplicate normalized prompt/attachment content across splits. It then:

1. Scores the original `SKILL.md` on train and validation.
2. Gives the proposer only train failures and passing train demonstrations.
3. Selects candidates by validation score, breaking ties toward shorter skill text.
4. Reveals holdout only after choosing a winner.
5. Requires holdout score at least `--min-holdout` (default `0.90`) and no worse than baseline.

```bash
npm run eval:optimize -- --agent-dir ./my-pack --skill-id spec-writer --train train.json --val val.json --holdout holdout.json --provider native --max-rounds 3 --candidates 2 --out-dir ./compiled-packs --report artifacts/optimizer.json
```

This is pure Node.js orchestration. L1 is always a hard gate; optional `--rubric` plus `--calibration` adds an admitted binary L2 judge. The original source pack is never modified. Receipts and `SKILL.md.patch` remain available on rejection, while an admitted changed skill can export a new patch-version pack. Use [chapter 6](06-lightweight-rollout-and-ab.md) only after offline and live evaluation support the candidate.
