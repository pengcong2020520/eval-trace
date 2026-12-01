# Verify release and rollback behavior

> **Audience**: Engineers integrating the release service  
> **Time**: About 5 minutes for local checks  
> **Prerequisites**: Node.js 24; Docker for PostgreSQL checks  
> **Result**: Verified routing, release gates, database fences and rollback during an outage

## Run the two evidence levels

Run the module checks first. These exercise constructed ledgers and real temporary files; they do not measure live model quality.

```bash
node --test tests/data.test.mjs tests/rollout.test.mjs
```

Then run the actual PostgreSQL integration. The command creates and removes its own container. It does not connect to an existing application database.

```bash
npm run test:postgres
```

The last line reports the number of passing database scenarios. `artifacts/postgres-integration.json` records the source commit, image digest and outcome. A failed scenario exits nonzero and keeps a failed receipt.

## Wire the authenticated host

Create [services](../reference/rollout-services.md) once for the application. Pass an explicit shared instance ID for PostgreSQL. Call `ready()` before accepting requests; an administrative database login fails readiness even if it can switch to a node role.

Feed session, task, turn, usage and event facts from authenticated server context. A live usage record needs a known price, currency and `source: 'live'`. An unknown price cannot become zero.

Create policies in off mode. Call `rollout.advance()` for shadow and canary progression; the service checks dwell and samples. Call `freezeExperiment()` after collecting the A/B cohort, then `promote()`. Do not accept a client-generated A/B report.

## Exercise rollback before launch

1. Resolve a candidate task so the router has a known stable policy.
2. Make the database adapter fail its next write.
3. Call `emergencyRollback()` with authenticated administrator context.
4. Check `localApplied` immediately and reject the next candidate dispatch.
5. Verify stable routing still works from memory.
6. Restore the database and call `flushRollbacks()`.

The returned persistence promise distinguishes an immediate local halt from a durable control-plane update. The [unit test](../../tests/rollout.test.mjs) runs this sequence and the promotion/rollback race.

After a rollback, the same candidate remains blocked. `resumeNewCandidate()` requires a different candidate hash and a completed durable rollback. It starts the new experiment in off mode.

## Verify the production boundary

Broadcast rollback notices to every node and connect dispatch to `assertDispatchAllowed()`. Bind runtime recycling to `shouldRecycle()` at an idle boundary. A disconnected replica must also lose its lease before it can dispatch work.

The package verifies local decisions and PostgreSQL write fences. Cluster broadcast, native process recycling and a live business experiment belong to the host integration's acceptance record. They are not implied by the local check output.
