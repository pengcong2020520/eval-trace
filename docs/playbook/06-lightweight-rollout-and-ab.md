# 6. Lightweight rollout and A/B statistics

Goal: move from evaluated versions to sticky local cohorts, stop failures quickly, and read adoption economics at the user level. Implementations: `app/server/rollout.mjs`, `app/eval/guardrails.mjs`, and `app/eval/ab-statistics.mjs`.

## Configure one SQLite rollout policy

`POST /admin/rollout` stores one policy per agent in the existing `eval-trace.sqlite`; no second database or rollout environment variable is needed. Modes are `off`, `shadow`, `canary`, `ab_50_50`, and `full`. Stable and canary versions must be distinct trusted catalogue variants with distinct hashes.

For non-whitelisted users, session assignment is:

```text
bucket = uint32(first 8 hex digits of SHA-256(instanceId + ":" + experimentId + ":" + ownerId)) mod 100
```

Canary mode compares the bucket with `canaryWeightPct`; A/B uses a 50% split. The session persists variant, hash, experiment, and whitelist status. Whitelisted owners always receive canary but are excluded from A/B cohorts and guardrails. Policy changes do not rewrite existing session bindings.

## Use idle shadow and a fast halt

Shadow mode runs canary only when fewer than four owners are active. It uses a temporary isolated directory and never writes the user's workspace, task/usage ledgers, or token budget. Shadow observations are not production A/B samples.

`POST /admin/rollout/rollback` sets mode off, increments `rollback_epoch`, adds the canary hash to blocked hashes, and refreshes the in-memory cache. Every new message, revision, or confirmation checks that cache without disk I/O. A blocked session receives `409 {error:"CANARY_ROLLED_BACK",stableVersion}`; this is the implemented sub-1 ms dispatch halt path, not a promise about external gateway cancellation.

Guardrails require at least `minSamples` (default 20) and complete live cost provenance. Defaults are error rate `<=0.02`, review rate `<=0.05`, nearest-rank p95 `<=12000 ms`, and average cost `<=0.25 CNY`. A strict threshold breach triggers rollback before the next dispatch. Unknown currency, non-live provenance, or incomplete prices make measurement unavailable rather than safe.

## Analyze frozen independent-user cohorts

`GET /admin/ab-metrics` uses terminal tasks inside `[windowStart,windowEnd)` and excludes whitelist, shadow, and evaluation-trial work. `computeABEvidence()` additionally requires a frozen ended window, matching hashes, unique tasks, nonoverlapping owners, known unit adoption value, positive cost and adoptions, and adequate users/tasks.

- **Wilson 95% interval:** bounds each arm's task-level adoption proportion without assuming a normal approximation near zero or one.
- **User-cluster permutation:** first computes each user's adopted-task fraction, then averages users per arm and permutes complete user clusters with 4,000 seeded iterations. One active user cannot dominate merely by submitting more tasks. Significance is `p < 0.05`.
- **True Token ROI:** `adoptions * unitAdoptedValue / total observed token cost`, using the configured common CNY or USD currency. `costPerAdopted = cost / adoptions`.

The minimum users per arm is the larger of the configured floor and the normal-approximation planning calculation from baseline rate and MDE. A returned `canPromote:true` additionally needs positive significant difference and canary ROI at least stable ROI.

## Keep fixtures out of promotion decisions

`POST /admin/ab-metrics/simulate` accepts supplied tasks or synthetic cohort knobs. It always returns `provenance:"fixture-analysis-only"` and `canPromote:false`, even when arithmetic significance is present. It exercises Wilson, cluster permutation, and ROI without model spend; it is not a production result.

Read [Integrated console contracts](../reference/platform-console-api.md#lightweight-rollout-and-ab-adoption) for the exact policy and metric payloads. A local engine can produce evidence and stop a cohort; an operator still owns deployment policy, independent review, and real-traffic interpretation.
