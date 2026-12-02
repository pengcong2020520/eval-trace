# Database schema and write fences

Implementation: [migrations](../../app/data/migrations/001-foundation.sql), [outbox migration](../../app/data/migrations/002-outbox.sql), [PostgreSQL adapter](../../app/data/postgres.mjs).

## Adapter status

| Adapter | Persistence | Security boundary | Evidence |
| --- | --- | --- | --- |
| SQLite demo | `platform.sqlite` | Host identity + composite facts | Local contract tests |
| PostgreSQL | `eval_trace` schema | Node role + owner/control epoch | Actual PostgreSQL 17 tests |

The workbench's existing task store is a separate SQLite engine. The host must publish facts to this adapter or adopt its PostgreSQL task tables. These migrations do not modify Codex's native SQLite history or an upstream tutorial schema.

## Relations

| Relation | Key | Main invariant |
| --- | --- | --- |
| `shards` | instance + shard | Node assignment and current epoch |
| `control_terms` | instance | One control node and current epoch |
| `owners` | instance + owner | Provisioned kind and shard |
| `sessions` | instance + owner + ID | Owner exists |
| `tasks` | instance + owner + ID | Session belongs to the same owner |
| `turns` | instance + owner + ID | Task and trace belong to that owner |
| `workspace_facts` | instance + owner + path | Hash and size are bounded |
| `usage` | instance + owner + ID | Task, shadow flag and known price |
| `adoption_events` | instance + owner + task + event key | Idempotent rating/adoption event |
| `rollout_policies` | instance + Agent | Mode/weight and epoch constraints |
| `rollout_operations` | instance + operation ID | Auditable, idempotent rollback |
| `cluster_outbox` | instance + owner + ID | Unique workflow-step-queue cluster |

`cluster_outbox` additionally binds thread, task and trace with composite foreign keys. Its unique cluster is `(instance, owner, thread, task, step, queue)`. Revisions share a task; unrelated workflow runs do not.

## Runtime roles

`eval_trace_node_a`, `eval_trace_node_b` and `eval_trace_node_c` are NOLOGIN, NOSUPERUSER, NOCREATEDB and NOCREATEROLE roles. An administrator provisions the actual login principal and grants only its node role. The adapter switches to that fixed role inside each transaction.

Runtime roles can read mappings but cannot create owners, edit shard assignments, alter control terms or rewrite migration checksums. Mapping changes require administrative operation.

Owner writes set `app.node`, `app.owner_id` and `app.shard_epoch`. The row trigger checks old and new owners and holds their mapping locks until commit. Invalid or stale context raises `SH001`.

Global policy/operation writes use `app.control_epoch`, not a user's shard epoch. The global trigger checks the control node for both old and new instance identities.

The lock-reader functions are narrowly scoped SECURITY DEFINER functions with an explicit search path. They acquire mapping locks without granting UPDATE on mappings. The actual role checks remain in invoker triggers; the lock helpers cannot mutate ownership.

## Migration contract

`migratePostgres()` requires an administrator. It takes an advisory transaction lock, verifies ordered SHA-256 checksums and applies missing migrations once. A changed prior checksum fails `MIGRATION_CHECKSUM_MISMATCH`.

`PostgresStore.verify()` checks the login principal is restricted, belongs to its node role and has the expected schema checksum. An admin connection fails `DATABASE_RUNTIME_ROLE_UNSAFE`.

## Limits and accounting

Snapshots are at most 16 KiB. Task/trace hashes have fixed formats. Costs are finite, nonnegative and less than 1,000,000 in CNY or USD; currency totals stay separate. Live usage requires `priceKnown: true`. Fixture costs remain fixture evidence.

Shadow usage must attach to a shadow task and is excluded from budget summaries. A/B excludes shadow, evaluation and seed tasks. Final adoption, positive rating, latest edit distance and total task cost remain separate fields.

Claims last 30 seconds by default. The worker retries transient errors with a bounded exponential delay and stops after ten attempts. The claim token and unexpired lease are required to acknowledge or reschedule a claim.

## Host responsibilities

The node role represents a service node, not one human user. Read methods always filter their owner argument; the HTTP layer must take that owner from authenticated context. Database roles do not authorize a browser to be an administrator.

The host must supply current shard/control epochs, distribute rollback notices, provision fixed evaluation/shadow identities and enforce native operating-system isolation. The adapter does not run an etcd election or a native CLI process.

## Whole-task accounting

Migration 003 adds `tasks.accounting_complete`, default false. A priced outline cannot attest a failed or interrupted final turn. The host marks a task complete for accounting only when every persisted turn has a complete valid receipt. Cohort `priceKnown` additionally requires that task marker. Missing receipts keep ROI unavailable; observed partial costs are retained as partial evidence. The first two migration checksums are preserved.
