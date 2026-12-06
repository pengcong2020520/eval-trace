# Evaluation math and a durable feedback loop

This page is for engineers deciding what the local evidence means.

The three console views are Workbench, Diagnostics and Evaluation. Evaluation runs expose gate status and admitted Pareto candidates. The flywheel panel reports feedback, reviewed cases, queued facts and outbox delivery. These values come from authenticated server data, not browser calculations.

## Analyze independent users

The reusable functions in `app/eval/ab-statistics.mjs` calculate a planning sample size, Wilson intervals, independent-user cluster permutation and a frozen two-arm evidence summary. `app/eval/guardrails.mjs` summarizes live-provenance error, review, latency and cost samples.

One person submitting many tasks still counts as one user cluster. The permutation function gives each user one vote by averaging that user's adopted-task proportion, then shuffles complete clusters. The evidence function rejects overlapping owners, duplicate tasks, open windows, unknown prices and mixed variants. Fixture analysis is explicitly labeled and cannot set `canPromote` true.

The analysis helpers feed the single-SQLite rollout engine in `app/server/rollout.mjs`, which implements sticky canary/A-B assignment, idle shadow execution, cached emergency halt and guardrail rollback. Fixture simulation can never promote. A real deployment decision still requires an operator process with independently validated live evidence; see [the rollout playbook](../playbook/06-lightweight-rollout-and-ab.md).

## Deliver a badcase once

After a workflow step is recorded, its outbox key includes instance, owner, thread, task, step and queue. Two workflows may share a native thread and step number; their task IDs keep them distinct. Revisions of one workflow remain one review item.

The SQLite worker claims an item with an expiring lease. A second worker cannot acknowledge an expired claim. External delivery retains the same idempotency key across retries and acknowledges locally only after success. Only a remote 404 initiates trace hydration; authentication and temporary failures retain their own codes.

Redacted snapshots are capped at 16 KiB and checked again for credential-shaped values. [The delivery guide](../guides/deliver-badcases-reliably.md) gives the concrete verification command. [The feedback tutorial](../getting-started/03-first-flywheel-loop.md) shows how a review note becomes an executable assertion.
