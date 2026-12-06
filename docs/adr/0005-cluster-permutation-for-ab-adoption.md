# ADR 0005: Analyze experiments by independent users

- **Status**: Accepted for the reusable analysis library
- **Modules**: `app/eval/ab-statistics.mjs`, `app/eval/guardrails.mjs`

## Context

One heavy user may submit many tasks. Treating those rows as independent people understates uncertainty.

## Alternatives

A row-level significance test ignores repeated-user correlation. A p-value supplied by a browser cannot establish provenance.

## Decision

The library computes each user's adopted-task proportion and shuffles disjoint user clusters between frozen arms. It reports tasks and unique users separately, validates complete live cost provenance, and labels fixture-only analysis. Planning sample size and task-level Wilson intervals are descriptive helpers.

## Consequences

The helper rejects small or overlapping samples, duplicate or immature tasks, unknown prices and invalid numbers. It returns a bound evidence digest; it does not route traffic or promote a version. External release decisions require separate live evidence and authorization.
