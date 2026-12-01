# ADR 0002: Give a request a causal runtime boundary

- **Status**: Accepted; strict replay implemented, production capability tap pending
- **Modules**: `app/runtime/replay-provider.mjs`, `app/scripts/replay-tap.mjs`

## Context

Several users can call the same model at the same time. Matching a gateway request to a task by timestamp or model name cannot prove who caused it. A subprocess must also never hold a shared gateway credential.

## Alternatives

A shared outbound proxy without a runtime capability cannot resolve ownership. Forking the upstream CLI to add headers makes every CLI upgrade a maintenance task.

## Decision

The production adapter gives each runtime a short-lived loopback capability and validates its current turn before forwarding. The replay provider already uses a local HTTP tap; its request fingerprint includes the full semantic prompt, instructions, tools and reference content.

## Consequences

Unknown replay requests fail rather than collide with an existing fixture. Handwritten tapes verify the protocol boundary. Production forwarding still needs ephemeral credential, cancellation, backpressure and trace-context acceptance tests.
