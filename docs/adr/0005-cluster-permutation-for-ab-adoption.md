# ADR 0005: Decide experiments by independent users

- **Status**: Accepted design; live A/B implementation pending
- **Modules**: production rollout adapter planned

## Context

One heavy user can submit thirty tasks a day. Counting those thirty rows as thirty independent people understates uncertainty and can produce a false experiment win.

## Alternatives

A row-level significance test ignores repeated-user correlation. A displayed p-value supplied by the browser is also not an authorization decision.

## Decision

Randomize by user, freeze an experiment window, exclude seed/evaluation/shadow traffic, and recompute the two-sided permutation test from disjoint user clusters on the server. Report task counts and unique-user counts separately. Use power requirements appropriate to the actual clustering.

## Consequences

Small samples, overlapping users, unknown cost currency, invalid numbers and a deteriorating candidate block full rollout. Promotion must bind the experiment, hashes and rollback epoch in a transaction. The design package's example of 392 independent tasks per arm is not a universal clustered-user power guarantee.
