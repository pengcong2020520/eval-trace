# Follow-up delivery after 0.2.0

This plan tracks work discovered while reviewing main `da7d085` on 2026-12-02. The original [release acceptance](release-acceptance.md) remains the historical baseline. Each implementation PR must pass local verification and all GitHub checks before merge; merged main is then checked again.

## Focused implementation PRs

| Work package | Result to review | Acceptance |
| --- | --- | --- |
| [Single-host recovery exclusion](https://github.com/pengcong2020520/eval-trace/pull/15) | A second application cannot recover or mutate a live process's data directory | Real competing processes, killed-owner recovery, startup/close cleanup and full regression |
| [Diagnostic execution waterfall](https://github.com/pengcong2020520/eval-trace/pull/12) | Existing span timings and hierarchy become an accessible visual timeline | Desktop/mobile ordering, geometry, missing/invalid timings, selection and safe text |
| [Evaluation failure evidence](https://github.com/pengcong2020520/eval-trace/pull/13) | Preserve the underlying failure, trial identity and verified partial usage | Actual HTTP failure/cancellation paths; incomplete bills remain unavailable; assertions stay unchanged |
| [Offline evaluation preflight](https://github.com/pengcong2020520/eval-trace/pull/11) | Check artifact admission with the console's validators and shared configuration | Missing gold blocks; bound protocol fixtures test admission; zero network calls and credential-free output |
| [Console acknowledgement and CI state observation](https://github.com/pengcong2020520/eval-trace/pull/14) | Keep feedback and session actions disabled through refresh; observe native state within its actual execution budget | Held HTTP refresh with an SSE completion; one feedback receipt; atomic mobile geometry; delayed native responses with bounded state polling and immediate terminal-failure reporting |

The implementation PRs improve software behavior and the next measurement. They do not replace the failed live baseline or supply human labels.

## Measured acceptance work

| Sequence | Inputs and action | Completion evidence |
| --- | --- | --- |
| 1. Reproduce redteam failures | Configure native runtime and gateway; rerun all 50 generated cases on the merged image | Commit/image identity, immutable report and task ledger; investigate the 12 historical timeouts, four tool-contract failures and one format failure |
| 2. Human calibration | Review at least 50 examples per binary rubric, including both classes; retain reviewer, time and exact input/output binding | Real two-order judge receipts, validated calibration artifact and explicit calibration quality |
| 3. Business L2/L3 | Supply a separate reviewed release set and bound native baseline; run offline preflight, then fresh baseline/candidate trials | L2 semantic/joint quality, L3 repeated-trial stability, complete failure and accounting evidence |
| 4. DSPy quality | Supply disjoint reviewed train, validation and holdout sets | Actual offline compilation, held-out score and an export that passed its configured gate |
| 5. Multimodal judging | Supply image gold and an admitted multimodal judge implementation | Image-semantic calibration plus failure tests; image hashes alone remain integrity evidence |
| 6. Production experiment | Deploy HTTPS and operator-owned credentials, declare business unit value and collect complete economic cost | Mature user cohorts, server-recomputed A/B evidence and tested rollback on the deployed environment |

Current checkout inputs do not include model credentials, human gold, business holdout data, production cohorts or an operator-selected host/domain. These tasks remain pending until those actual inputs exist. No generated fixture is substituted for them. [Human review preparation](../guides/prepare-human-review.md), [evaluation jobs](../reference/evaluation-jobs.md) and the [local stack guide](../guides/run-local-stack.md) describe their existing entry points.

## Distributed recovery PR sequence

The single-host journal and workspace remain local state. PostgreSQL fact fences alone cannot fence SQLite mutations, file writes or an already running model call. Cross-host recovery needs these separately reviewable changes:

1. **Replication contract and durable log:** choose the authoritative journal, replicate artifacts and input bytes, define acknowledged commit position and consistent snapshot boundaries. Validate checksums, missing tails and bounded repair before serving any recovered task.
2. **Leadership and dispatch fencing:** introduce an operator-configured lease/consensus service and monotonic leader epoch. Bind every dispatch, accepted completion and artifact adoption to that epoch; losing leadership must stop serving and reject late completions.
3. **Takeover and tail repair:** recover only the committed prefix, identify uncertain model turns, reconcile workspace hashes and require explicit retry where completion is unknown. Do not replay external effects automatically.
4. **Multi-host acceptance:** kill, pause and partition the old leader; inject stale writes and delayed completions. Verify one serving leader, no cross-owner data, no duplicated accepted artifact and an auditable recovery boundary. Include restore and rollback procedures before production enablement.

The replication backend and target topology must be chosen before these implementation PRs. A local exclusive lock is a prerequisite for today's deployment; it does not implement cross-host replication or certify shared-filesystem safety.
