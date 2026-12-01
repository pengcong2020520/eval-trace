# ADR 0001: Keep rollout versions in one runtime

- **Status**: Accepted design; local queue implemented, Linux runtime acceptance pending
- **Modules**: `app/server/application.mjs`

## Context

Two versions of the same agent must not write the same user's native SQLite history at the same time. Splitting the history directory by version avoids that lock but loses continuity and doubles resident memory.

## Alternatives

Starting both versions per user increases memory and creates ownership ambiguity. Rebuilding conversation history in the web service duplicates the native runtime's state model. Both approaches increase the number of states a rollback must reconcile.

## Decision

Serialize one user's tasks. A production runtime replacement may occur only at an idle boundary and retains the same user history directory. Different agent identities are a separate capability; the rollout rule concerns versions of one agent.

## Consequences

The MVP enforces owner serialization and a maximum of four active owners. Actual OS uid allocation, native Codex persistence and Linux memory limits require the production runtime adapter and its container tests.
