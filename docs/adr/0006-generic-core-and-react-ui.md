# ADR 0006 · Separate the evaluation platform from the agents it evaluates

**Status** Accepted for V1. This record defines the migration boundary. The [HTTP reference](../reference/ui-and-api-contracts.md) describes the interfaces shipped in the current revision.

## Why this change

The same person can find a slow call, inspect a reply, label a defect and check a release. In v0.2 those tasks required different consoles, storage conventions and access rules. Adding a new kind of agent meant adding routes, business-specific fields and bespoke screens.

## Decision

Keep one Node 24 application, a single SQLite data file in WAL mode and an exclusive application lock. Accept agent telemetry through OTLP/HTTP JSON or the versioned HTTP API. The sandbox, external clients and experiment runner share the same trace, span and score model. The authenticated principal determines ownership.

The operator starts with the user's input and the observed output. A stable link opens a specific span with its timing, parent and supporting evidence. Retrieval, tool calls, conversations and media are generic payloads. Application-specific routing, prompts, knowledge stores and grading conventions belong to the agent under test.

| Record | What it preserves |
| --- | --- |
| Trace and spans | Redacted observations, source, identifiers and measured timings. Missing evidence stays unknown. |
| Dataset version | Frozen inputs, splits, expected behavior, assertions and links to source traces. |
| Experiment and trials | Repeated executions bound to a specific dataset version and agent configuration. |
| Scores and reviews | Evaluator identity, evidence and independent human decisions. Automated scores cannot stand in for human labels. |
| Release history | Policy revisions, admission evidence, incidents and recovery decisions. Rehearsals stay separate from live traffic. |

Use one React 19 console built with TypeScript and Vite 6. The server serves static files under a strict content security policy. The build toolchain is a development dependency. UI state belongs to the selected view and URL. Only active jobs need periodic updates.

## Migration and recovery

The [v0.2 archive](https://github.com/pengcong2020520/eval-trace/tree/archive/v0.2-with-vertical-demos) preserves the complete code at `96636536a714ce9700a3e74ce88323ff7b71fe09`. The archive contains the original acquisition, consultation and video workflows. It excludes local runtime data, credentials and private knowledge files.

To inspect the archived application alongside V1, run the following from the repository root. Start the archived application in that checkout using its own data directory and port.

```bash
git fetch origin tag archive/v0.2-with-vertical-demos
git rev-parse 'archive/v0.2-with-vertical-demos^{commit}'
git worktree add --detach ../eval-trace-v02 96636536a714ce9700a3e74ce88323ff7b71fe09
```

Check the resolved commit against the hash above. Keep an independent backup of the data directory. The V1 migration takes a consistent pre-upgrade SQLite snapshot before changing an existing database. Restore a backup only with the service stopped and in a separate directory. Keep the matching workspace files with the restored database. Never share a live data directory between the two releases.

## Acceptance

- Trace IDs survive out-of-order ingestion and retries. Search and retention follow database changes. Referenced traces survive retention.
- Owners see only their own tasks. Blind reviewers receive only an assigned input and observable results. Administrative access to private runtime payloads is audited.
- A reviewed defect can enter a dataset, produce a reproducible regression and be compared across versions. Only development samples may enter the judge prompt as examples.
- Release decisions require matching live evidence and a calibrated judge. Changing the version, rubric or model invalidates the relevant evidence.
- A clean build must support zero-key replay, desktop and mobile browsers, packaged startup and offline evaluation.
