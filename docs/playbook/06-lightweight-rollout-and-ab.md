# 6. Lightweight rollout and A/B statistics

Move evaluated agent versions into sticky local cohorts, halt regressions quickly, and measure adoption economics at the user level. This chapter covers `app/server/rollout.mjs`, `app/eval/guardrails.mjs`, and `app/eval/ab-statistics.mjs`.

## Configure a single SQLite rollout policy

`POST /admin/rollout` stores one policy per agent inside the existing `eval-trace.sqlite` database. You need no second database or rollout environment variable. Supported modes are `off`, `shadow`, `canary`, `ab_50_50`, and `full`. Both stable and canary versions must be distinct trusted catalogue variants with distinct hashes.

For non-whitelisted users, the server assigns each session deterministically.

```text
bucket = uint32(first 8 hex digits of SHA-256(instanceId + ":" + experimentId + ":" + ownerId)) mod 100
```

Canary mode compares the bucket against `canaryWeightPct`. A/B mode uses a 50% split. Each session persists its variant, hash, experiment, and whitelist status. Whitelisted owners always receive canary and stay excluded from A/B cohorts and guardrails. Later policy changes never rewrite existing session bindings.

## Isolate shadow traffic and halt fast on rollback

Shadow mode invokes the canary only when fewer than four owners are active. It runs in a temporary isolated directory and never writes the user's workspace, task or usage ledgers, or token budget. Shadow observations stay separate from production A/B samples.

`POST /admin/rollout/rollback` flips the mode to `off`, increments `rollback_epoch`, appends the canary hash to blocked hashes, and refreshes the in-memory cache. Every new message, revision, or confirmation checks that cache without disk I/O. A blocked session receives `409 {error:"CANARY_ROLLED_BACK",stableVersion}`. That sub-1 ms halt stops local dispatch and makes no promise about external gateway cancellation.

Guardrails wait for at least `minSamples` (default 20) and complete live cost provenance before judging a rollout.

| Guardrail metric | Default ceiling |
| --- | --- |
| Error rate | `<=0.02` |
| Review rate | `<=0.05` |
| Nearest-rank p95 latency | `<=12000 ms` |
| Average cost | `<=0.25 CNY` |

A strict breach of any ceiling triggers rollback before the next dispatch. Unknown currency, non-live provenance, or incomplete pricing marks measurement unavailable so the engine avoids treating unmeasured traffic as safe.

## Analyze frozen independent-user cohorts

`GET /admin/ab-metrics` filters to terminal tasks inside `[windowStart,windowEnd)` and excludes whitelist, shadow, and evaluation-trial work. `computeABEvidence()` also requires a frozen ended window, matching hashes, unique tasks, nonoverlapping owners, known unit adoption value, positive cost and adoptions, and adequate users and tasks.

| Method | Role in the cohort readout |
| --- | --- |
| Wilson 95% interval | Bounds each arm's task-level adoption proportion without assuming normality near zero or one |
| User-cluster permutation | Computes each user's adopted-task fraction, averages users per arm, and permutes full user clusters across 4,000 seeded iterations so one active user cannot dominate by task volume (significance `p < 0.05`) |
| True Token ROI | Computes `adoptions * unitAdoptedValue / total observed token cost` in the configured common `CNY` or `USD` currency, alongside `costPerAdopted = cost / adoptions` |

The minimum users per arm is the larger of the configured floor and the normal-approximation planning estimate derived from baseline rate and MDE. Returning `canPromote:true` also requires a positive significant difference and canary ROI at or above stable ROI.

## Keep fixtures out of promotion decisions

> [!IMPORTANT]
> `POST /admin/ab-metrics/simulate` always returns `provenance:"fixture-analysis-only"` and `canPromote:false`, even when arithmetic significance appears.

That endpoint accepts supplied tasks or synthetic cohort knobs to exercise Wilson intervals, cluster permutation, and ROI without model spend. Its output never qualifies as a production result.

See [Integrated console contracts](../reference/platform-console-api.md#lightweight-rollout-and-ab-adoption) for exact policy and metric payloads. The local engine generates evidence and stops failing cohorts, while an operator retains ownership of deployment policy, independent review, and real-traffic interpretation.
