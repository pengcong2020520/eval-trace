# Platform service interfaces

Entry point: [createServices](../../app/data/services.mjs).

## Construction

`createServices({ dataDir, instanceId, postgres, transport, shadowOwnerId, executeShadow, capacity, now, broadcast })` returns durable data hooks, a router, guardrail monitor and optional worker/shadow runner.

| Option | Default | Contract |
| --- | --- | --- |
| `dataDir` | Required for demo | Private state directory |
| `instanceId` | Durable local identity | Explicit shared UUID for PostgreSQL |
| `postgres` | Absent | Pool, node ID, shard/control epochs |
| `transport` | Absent | Trace lookup, hydration, queue delivery |
| `shadowOwnerId` | Absent | Administratively provisioned dedicated identity |
| `executeShadow` | Absent | Trusted executor honoring supplied capability |
| `capacity` | Four slots | Shared primary/shadow reservation object |
| `now` | System clock | Injectable test clock, never client input |
| `broadcast` | No peer transport | Host rollout-notice distribution |

Call `await services.ready()` before serving traffic. The returned mode is `sqlite-demo` or `postgres-fenced`; neither label asserts that native process isolation or remote telemetry has been accepted.

## Publishing facts

Take `ownerId` from authenticated server context.

- `recordSession(ownerId, { id, name })`
- `recordTask(ownerId, { taskId, threadId, agentHash, variant, experimentId, status, createdAt, finishedAt, elapsedMs, contractPassed, isShadow, isEval, isSeed })`
- `recordTurn(ownerId, { id, taskId, traceId, stepIndex, snapshot, elapsedMs })`
- `recordUsage(ownerId, { id, taskId, cost, currency, source, priceKnown, isShadow })`
- `recordEvent(ownerId, { taskId, key, type, createdAt, editDistance })`
- `recordWorkspaceFact(ownerId, { path, sha256, size })`
- `enqueueBadcase(ownerId, { threadId, taskId, traceId, stepIndex, queueId, snapshot })`

Usage `source` is `live` or `fixture`. `priceKnown` must be true for live usage. `artifact_adopted` events supply final adoption; ratings use a stable event key so an up/down change does not create another rating.

## Release decisions

- `configureRollout(actor, input)` creates an off policy.
- `rollout.advance({ agentId, actor })` moves one eligible tier.
- `rollout.freezeExperiment({ agentId, actor })` closes the A/B window.
- `rollout.evidence(agentId)` computes a bound report from persisted facts.
- `rollout.promote({ agentId, actor })` recomputes evidence atomically.
- `rollout.emergencyRollback({ agentId, actor, reason })` applies local blocking synchronously and returns a persistence promise.
- `rollout.flushRollbacks()` retries pending durable operations.
- `rollout.applyRollbackNotice(notice)` applies a trusted peer notice.
- `rollout.resumeNewCandidate({ actor, input })` requires a different hash after durable rollback.
- `rollout.assertDispatchAllowed({ agentId, agentHash })` guards every new turn.
- `rollout.shouldRecycle({ agentId, ownerId, currentHash, hasActiveTurn })` checks the idle boundary.

`actor` is trusted server context with an admin role. There is no promotion argument for a browser's A/B report. A report contains experiment/window/hashes/epoch, user and task counts, cost provenance, permutation result and its digest.

## Delivery and shadow execution

`worker.pollOwner(ownerId)` claims at most one due item. `sweep(ownerIds)` uses that worker for the supplied served owners. Missing transport returns `TELEMETRY_NOT_CONFIGURED`; it does not invent a successful delivery.

`shadow.run({ sourceOwnerId, inputSnapshot, canaryHash, taskId })` accepts text and hashed input files. Its executor receives the dedicated owner, temporary workspace, tool capability and `isShadow`/environment labels. The host must publish a dedicated shadow task before recording its usage. The helper reports `osIsolated: false`.

`budgetUsage(ownerId)` returns separate currency totals excluding shadow usage. `outbox(actor, ownerId)` and the store's `audit()` expose real persisted state for admin surfaces. `close()` closes the owned local store; callers close a provided PostgreSQL pool themselves.

## Integrated host behavior

The application journals authenticated facts before external delivery, uses canonical owner-bound task keys and drains through facts arriving during the same dispatch fence. `controlWrite(operation)` holds the current control mapping for shared local approvals. Usage inserts are idempotent by receipt ID; `accountingComplete` on a task is required before a cohort can claim its whole cost is known.

The native stack uses [the native shadow executor](native-shadow-contract.md), which replaces the generic temporary-workspace helper at bootstrap. It publishes its own shadow-only session/task/turn/usage under a dedicated read-only owner and shares the application's four-slot capacity.

Policy currency is CNY or USD. `unitValue` is null until `unitValueKnown` is explicitly set through an authenticated valuation declaration. Missing value or incomplete/zero ROI cost prevents promotion. The value is an operator declaration, not a fabricated adoption benefit.
