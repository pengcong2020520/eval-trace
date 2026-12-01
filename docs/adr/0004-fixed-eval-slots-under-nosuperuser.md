# ADR 0004: Reuse fixed evaluation accounts

- **Status**: Accepted; demo slots exist, PostgreSQL role acceptance pending
- **Modules**: `app/server/application.mjs`, `app/scripts/offline-eval.mjs`

## Context

A restricted production database role should not create or delete users for every test. Repeated operating-system uid allocation also leaks an effectively finite resource.

## Alternatives

Dynamic test accounts require elevated privileges in a runtime process. Sharing an account among concurrent trials lets one test reset another test's workspace.

## Decision

Initialize four fixed evaluation accounts administratively. Acquire a slot lease for each independent trial, reset only its test workspace and release it after completion. Evaluation-only reset must require both account membership and an independent reset secret.

## Consequences

The local app seeds fixed demo slots. Production lease, reset and NOSUPERUSER permission checks remain explicit adapter gates. A successful demo account login does not prove database role enforcement.
