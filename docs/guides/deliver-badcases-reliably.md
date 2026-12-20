# Deliver one useful badcase despite a service failure

> **Audience**: Engineers connecting traces to a review queue<br>
> **Time**: About 5 minutes<br>
> **Prerequisites**: Node.js 24 and a host publishing redacted turn snapshots<br>
> **Result**: A leased, retriable SQLite outbox delivery with accurate hydration status

Sending traces directly to a review queue can drop evidence during temporary errors or when a trace is missing on the server. Use this guide to enqueue a redacted turn snapshot into the local SQLite outbox, configure an optional Langfuse v4 transport, verify failure handling, and read each delivery state.

## Publish a complete logical step

Record the authenticated session, task, and turn before calling `enqueueBadcase()`. SQLite foreign keys enforce owner and task relationships. The snapshot must already be redacted and fit within 16 KiB of UTF-8 JSON.

The unique cluster key includes the task ID. Keep the same task ID for revisions of one workflow. Use a new task ID for a separate workflow, even if both use the same native thread.

## Configure transport separately

`createLangfuseV4Transport()` accepts a Langfuse base URL, parent-held Basic authentication, observation adapter, OTLP ingest endpoint, and annotation queue ID. `OutboxWorker` from `app/flywheel/outbox-worker.mjs` uses `SqliteStore` from `app/data/sqlite-store.mjs`. Keep credentials in the parent environment, outside workspaces, snapshots, and reports.

For an optional remote service, set `LANGFUSE_ANNOTATION_QUEUE_ID`, `LANGFUSE_BASE_URL`, `LANGFUSE_OTEL_BASIC_AUTH`, `OTEL_TRACES_URL`, and `OTEL_INGEST_TOKEN`. The local replay application needs none of them. See [Configuration](../reference/env-and-config.md) for the full variable list.

## Verify failure behavior

Run the contract check below.

```bash
node --test tests/data.test.mjs tests/langfuse-v4.test.mjs
```

The HTTP contract tests serve local 404, 401, and 503 responses. Only 404 invokes hydration. Temporary errors retain queued items, while authentication failure becomes a visible dead item. A retry keeps the external idempotency key. A 409 from an annotation queue is interpreted according to that queue's duplicate-item response.

## Read the states

| State | Meaning |
| --- | --- |
| `queued` | Ready now or waiting for its retry time |
| `running` | Owned by an unexpired claim token |
| `completed` | External delivery succeeded and the current claim acknowledged it |
| `dead` | Permanent failure or ten unsuccessful attempts. Inspect its failure code |

The `hydrated` bit indicates that this worker supplied a missing trace. It stays false when the trace existed already. If a response is lost after external success, the unchanged idempotency key makes a retry safe.
