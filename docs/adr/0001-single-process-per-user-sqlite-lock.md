# ADR 0001: Keep rollout versions in one runtime

- **Status**: Accepted; owner serialization and local application ownership implemented
- **Modules**: `app/server/application.mjs`, `app/server/application-lock.mjs`

## Context

Two versions of the same agent must not write the same user's native SQLite history at the same time. Splitting the history directory by version avoids that lock but loses continuity and doubles resident memory.

## Alternatives

Starting both versions per user increases memory and creates ownership ambiguity. Rebuilding conversation history in the web service duplicates the native runtime's state model. Both approaches increase the number of states a rollback must reconcile.

## Decision

Acquire a local directory lock before provider/service bootstrap or task recovery, and hold it until all application drains have stopped. The OS releases this lock after process death. Refuse a concurrent application instead of interpreting its live tasks as interrupted work.

Serialize one user's tasks. A production runtime replacement may occur only at an idle boundary and retains the same user history directory. Different agent identities are a separate capability; the rollout rule concerns versions of one agent.

## Consequences

The application enforces one process per local data directory, owner serialization and a maximum of four active owners. Native Linux UID isolation has separate container tests. Directory ownership is a single-host invariant; distributed leases, native-state replication and consistent-tail repair remain separate work.
