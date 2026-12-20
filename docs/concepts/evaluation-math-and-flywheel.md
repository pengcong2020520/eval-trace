# Evaluation math and a durable feedback loop

Console metrics in Eval Trace come from authenticated server data without browser calculations. The three console views are Workbench, Diagnostics and Evaluation, where Evaluation runs expose gate status and admitted Pareto candidates, and the flywheel panel reports feedback, reviewed cases, queued facts and outbox delivery. This page is for engineers deciding what the local evidence means.

## Analyze independent users

| Module | What it handles |
| --- | --- |
| `app/eval/ab-statistics.mjs` | Calculates planning sample size, Wilson intervals, independent-user cluster permutation and a frozen two-arm evidence summary |
| `app/eval/guardrails.mjs` | Summarizes live-provenance error, review, latency and cost samples |
| `app/server/rollout.mjs` | Runs the single-SQLite rollout engine fed by those analysis helpers, providing sticky canary/A-B assignment, idle shadow execution, cached emergency halt and guardrail rollback |

One person submitting many tasks still counts as one user cluster. The permutation function gives each user one vote by averaging that user's adopted-task proportion, then shuffles complete clusters. The evidence function rejects overlapping owners, duplicate tasks, open windows, unknown prices and mixed variants.

> [!IMPORTANT]
> Fixture analysis is explicitly labeled and cannot set `canPromote` true, and fixture simulation can never promote. A real deployment decision still requires an operator process with independently validated live evidence. See [the rollout playbook](../playbook/06-lightweight-rollout-and-ab.md).

## Deliver a badcase once

After a workflow step is recorded, its outbox key includes instance, owner, thread, task, step and queue. Two workflows may share a native thread and step number, while their task IDs keep them distinct. Revisions of one workflow remain one review item.

1. The SQLite worker claims an item with an expiring lease.
2. A second worker cannot acknowledge an expired claim.
3. External delivery retains the same idempotency key across retries and acknowledges locally only after success.

Only a remote 404 initiates trace hydration, while authentication and temporary failures retain their own codes. Redacted snapshots are capped at 16 KiB and checked again for credential-shaped values.

## Where to go next

- Use [the delivery guide](../guides/deliver-badcases-reliably.md) for the concrete verification command.
- Follow [the feedback tutorial](../getting-started/03-first-flywheel-loop.md) to see how a review note becomes an executable assertion.
