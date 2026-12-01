# Data, rollout and flywheel acceptance

This record describes the local package verification before publication. GitHub checks bind the later PR head; a rebase requires the combined checks again.

## Verified locally

| Check | Result | Evidence level |
| --- | --- | --- |
| `npm run verify` | Passed | Actual local application regression |
| Node tests | 31 passed | Contracts, local HTTP and filesystem |
| Browser journeys | 4 passed | Desktop and 390px Chromium |
| Offline L1 | 3 passed | Handwritten protocol fixtures |
| Documentation | 26 documents passed | Links, drift and executed Quickstart |
| Package smoke | Passed | Packaged replay application boot |
| `npm run test:postgres` | 11 scenarios passed | Real PostgreSQL 17 roles and writes |

The PostgreSQL command starts an isolated container from a pinned image digest and removes it afterwards. Its generated receipt is `artifacts/postgres-integration.json`. Commit, dirty state and source digest distinguish a local edited checkout from a clean CI commit.

## What the database tests demonstrate

- Ordered checksums apply migrations once and reject a changed prior checksum.
- Runtime roles cannot provision owners or rewrite migration state.
- Wrong node, owner context and stale shard/control epoch writes fail.
- A real restricted login works; an admin database connection fails production readiness.
- Composite relationships reject a task attached to another session.
- Concurrent claims, expired leases and stable delivery keys preserve one logical workflow-step item.
- Separate tasks in one native thread remain separate clusters.
- Cost and adoption preaggregation avoids repeated-event multiplication.
- A promotion/rollback race leaves the failed candidate blocked.

The cohort rows used to exercise accounting and significance are constructed test data. Their synthetic difference is not a live adoption-rate result.

## What the module tests demonstrate

User bucketing stays stable across node identities. A runtime cannot recycle during an active turn. Memory blocking happens before a failed database write, and known stable routing remains available. Promotion recomputes persisted evidence instead of trusting a browser report.

Progressive stages require their dwell time and sample contracts. Unpriced, nonfinite, wrong-currency, fixture-only, immature or overlapping-user evidence cannot promote a release.

The outbox distinguishes 404 from authentication and service errors, preserves successful hydration across a failed queue delivery, and rejects stale acknowledgement. Shadow tests use actual temporary files to reject unknown tools, input writes, overwrites and symlinks while keeping the real workspace and user budget unchanged.

## Explicit integration work

This package provides [service hooks](../reference/rollout-services.md). The existing workbench has not yet been switched to its PostgreSQL task store. The host must publish authenticated facts, connect dispatch/recycling, schedule served-owner outbox polling and distribute rollback notices.

The shadow tool helper reports `osIsolated: false`. Native uid, filesystem and network isolation remain the native runtime/container boundary. No local statistical or module test is presented as a remote Langfuse acceptance, a live model result or a deployed production experiment.
