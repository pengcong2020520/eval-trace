# Deliver one useful badcase despite a service failure

> **Audience**: Engineers connecting traces to a review queue  
> **Time**: About 5 minutes  
> **Prerequisites**: Node.js 24; a host publishing redacted turn snapshots  
> **Result**: A leased, retriable queue delivery with accurate hydration status

## Publish a complete logical step

Record its authenticated session, task and turn before calling `enqueueBadcase()`. PostgreSQL enforces those composite owner relationships. The snapshot must already be redacted and fit within 16 KiB of UTF-8 JSON.

The unique cluster key includes the task ID. Use the same task ID for revisions of one workflow; use a new task ID for a separate workflow, even if both use the same native thread.

## Configure transport separately

`createLangfuseTransport()` accepts the base URL, parent-held Basic authentication and a hydration callback from the observability adapter. Keep its credential out of workspaces, snapshots and reports. The transport uses a bounded request timeout and HTTPS except for local loopback testing.

The [interface reference](../reference/rollout-services.md) lists the required methods. The host calls `worker.pollOwner()` only for owners it currently serves. PostgreSQL checks that owner's current shard epoch before any claim or acknowledgement.

## Verify failure behavior

```bash
node --test tests/data.test.mjs
```

The HTTP contract test serves actual local 404, 401 and 503 responses. It verifies that only 404 invokes hydration, a temporary error keeps the item queued, and authentication failure becomes a visible dead item.

A delivery retry keeps the same external idempotency key. A 409 from the annotation queue is treated as the queue's duplicate-item response. Validate that contract against your configured Langfuse version before production acceptance.

## Read the states accurately

- `queued`: ready now or waiting for its next retry time.
- `running`: owned by an unexpired claim token.
- `completed`: external delivery succeeded and the same lease acknowledged it.
- `dead`: permanent failure or ten unsuccessful attempts; requires operator review.

The `hydrated` bit means this worker actually supplied a missing trace. It stays false when the trace already existed. A response lost after external success can leave the database unacknowledged; idempotent external delivery is what makes that retry safe.

Do not clear dead items to make a dashboard green. Inspect their failure code and repair transport or credentials before requeueing through an audited administrative operation.
