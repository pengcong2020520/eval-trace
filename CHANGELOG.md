# Changelog

Changes follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

- Use built-in SQLite for all durable facts and optional outbox delivery; remove PostgreSQL and application Compose deployment files.
- Retain independent-user A/B and guardrail analysis as standalone evaluation helpers while removing the rollout and shadow runtime controls.
- Keep the three console views; Evaluation now shows gates, Pareto evidence and flywheel/outbox state.
- Hold exclusive local application ownership through startup recovery and every shutdown cleanup path.
- Add a Diagnostics waterfall from recorded span timings, hierarchy and unavailable-value labels.
- Preserve evaluation failure causes and verified partial usage; add offline artifact admission checks with zero network calls.
- Keep console actions disabled until state refresh settles; make browser geometry checks and native CI state observation deterministic.

## [0.2.0] - 2026-12-02

### Runtime

- Added pinned native Codex, private Linux UIDs, four shared slots and an authenticated OpenCode Go sidecar.
- Added image input, numbered stream replay, hash-bound previews/adoption and protected native account provisioning.
- Added exact parent tools, shared knowledge revision approvals and isolated native shadow execution.
- Added fenced PostgreSQL facts, durable dispatch draining, complete-cost accounting and tested container recovery.
- Added actual Collector/Langfuse V4 observation delivery and three API-backed consoles.

### Eval

- Added persistent L1/security jobs, real repeated-trial transport and strict calibration/baseline admission for L2/L3.
- Added catalog-attested two-order judges, version-bound evidence and offline DSPy compile/holdout gates.
- Added desktop/mobile, native Linux, PostgreSQL and backup gates to GitHub CI.
- Recorded an actual generated-redteam baseline of 33/50 passes; failures remain visible and block quality claims.

### Flywheel

- Added blind review, F1–F5 triage, separate regression/calibration targets and reviewed dataset export.
- Added real annotation queue delivery with response-loss retry protection.
- Added sticky rollout, fenced policy changes, memory-first rollback and user-cluster promotion gates.
- Prepared empty human-calibration templates and the pending-review entry; no human gold or production experiment is claimed.

## [0.1.0] - 2026-12-01

### Runtime

- Added the zero-key authenticated MVP with persistent workflows, review boundaries and owner workspaces.
- Added deterministic Responses SSE protocol replay with explicit fixture provenance.

### Eval

- Added unit, smoke, HTTP/browser, offline and packaged-deployment gates.
- Added a deliberate damaged-output regression check.

### Flywheel

- Added negative-feedback deduplication, reviewer annotations and executable regression export.
