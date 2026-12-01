# Let a release earn its next step

This page is for engineers deciding how to release a new Agent version. It explains how a task, a review signal and a release decision stay connected.

The routing, statistical checks and durable outbox are implemented and tested. PostgreSQL role and lease checks have run against a real local PostgreSQL 17 container. The current workbench still uses its SQLite task engine; the host must wire these [service hooks](../reference/rollout-services.md) before a production deployment uses them.

## One user, one variant

If a user changes version halfway through a workflow, the next answer may inherit context built under a different set of instructions. An experiment would also mix the two versions' outcomes.

The router hashes the experiment ID and owner ID. It deliberately excludes the machine ID: moving a user to another node keeps the same assignment. A version change becomes a runtime restart only at an idle boundary. An active turn finishes under the version that started it.

## Small steps before full traffic

The supported sequence is off → shadow → 5% → 20% → 50/50 A/B → full. Only the server advances it.

Shadow must spend at least 24 hours gathering fifty completed, contract-passing live samples. Each canary tier spends another 24 hours gathering enough priced live samples to check errors, review failures, execution latency and cost. Sample counts and elapsed time are evidence, not controls the browser can override.

A shadow run uses a dedicated identity and atomically reserves capacity while leaving one slot for primary work. Its supplied tool capability allows read-only input access and create-only draft/output writes. Unknown tools, shared-resource writes, shell and network calls never pass through that capability.

> [!IMPORTANT]
> The shadow helper is a tool capability boundary. A caller that launches arbitrary native code must add operating-system uid, filesystem and network isolation. A `dry-run` argument or a read-only file mode does not provide that isolation by itself.

## A rollback starts in memory

Waiting for a broken database before stopping a broken version would make the failure worse. The router marks the candidate blocked in memory before attempting any database write or broadcast.

Existing candidate sessions then fail their next dispatch with `CANARY_ROLLED_BACK`. Known stable routing continues from the in-memory policy even during a database outage. The rollback remains pending until its durable, idempotent operation succeeds. Other nodes apply the same notice through the host's broadcast adapter.

The local map cannot protect another disconnected machine on its own. A production control plane must distribute notices and enforce its node lease. The database guard checks the control epoch; it is separate from each user's shard epoch.

## Count people before declaring a win

One person submitting thirty tasks is still one person. The decision statistic gives each user one vote: their adopted-task proportion. A two-sided permutation test shuffles complete user clusters between the arms, preserving each user's workload.

The server rejects overlapping owners, duplicate tasks, unfinished outcomes, mismatched hashes, an open experiment window, missing prices, mixed currencies and fixture-only samples. The window must be frozen before promotion.

The default planning example requires 392 users per arm for a baseline of 45% and an absolute change of 10 percentage points. The implementation applies that bound to independent users, not repeated task rows. Teams should still choose their meaningful effect and assess the assumptions for their own population. Task-level Wilson intervals are descriptive; the clustered test makes the decision.

Final artifact adoption and a positive rating remain separate signals. Cost per adopted outcome includes failed, cancelled and revised work. Multiple usage rows and adoption events are aggregated before joining, so repeated events cannot multiply the bill. The latest adoption event supplies the final edit distance.

## A badcase gets a durable handoff

After a workflow fails, its outbox key includes instance, owner, thread, task, step and queue. The task ID matters: two unrelated workflows can share the same native thread and step number. Revisions of one workflow remain one review item.

A worker claims that item with an expiring lease. A second worker cannot acknowledge the first worker's expired claim. External delivery carries the same idempotency key on every retry; database acknowledgement happens only after delivery succeeds.

Only a remote 404 means a trace needs hydration. Authentication errors and temporary service failures keep their own failure codes. A transient failure schedules a bounded retry; repeated or permanent failures become visible dead items. Existing traces do not inflate hydration counts.

The snapshot boundary accepts a maximum of 16 KiB of already redacted JSON. It rejects credential-shaped strings, cycles and oversized UTF-8 content. Producer-side redaction is still required; the snapshot validator is a second check.

## Keep the lesson executable

A review note records what failed. An assertion records what must stay fixed. The [local flywheel tutorial](../getting-started/03-first-flywheel-loop.md) demonstrates that distinction without a model key.

The next release still has to show the new assertion failing on the old behavior and passing on the repair. A queue entry, a synthetic uplift or a green module test cannot replace that evidence.

See the [database contract](../reference/db-schema-and-sharding.md), [release guide](../guides/canary-rollout-and-emergency-halt.md) and [bounded delivery guide](../guides/deliver-badcases-reliably.md) for the concrete interfaces.
