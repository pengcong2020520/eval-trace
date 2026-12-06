# ADR 0004: Reuse fixed evaluation accounts

- **Status**: Accepted; implemented in the local application
- **Modules**: `app/server/application.mjs`, `app/scripts/offline-eval.mjs`

## Context

Fresh trials need separate owner state. Repeated operating-system UID allocation for throwaway users consumes a finite resource.

## Alternatives

Dynamic test accounts complicate lifecycle and credential management. Sharing an account among concurrent trials lets one test reset another trial's workspace.

## Decision

Provision four fixed evaluation accounts. Acquire a slot lease for each trial, reset only its workspace and release the lease after completion. Evaluation-only reset requires both account membership and an independent reset secret.

## Consequences

Demo slots exist locally. Native runs need operator-provisioned passwords and reset capability. A successful demo login is a protocol check, not live-model quality evidence.
