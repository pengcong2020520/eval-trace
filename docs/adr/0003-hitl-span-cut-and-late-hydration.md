# ADR 0003: End execution before human review

- **Status**: Accepted; local attempt links implemented, remote late hydration pending
- **Modules**: `app/server/application.mjs`

## Context

A person may spend hours reviewing an outline. Including that wait in model execution latency would make a healthy runtime look slow. A later complaint can also arrive after the telemetry sampler has discarded its trace.

## Alternatives

Keeping one root span open across the review period inflates execution latency. Sampling only errors observed during execution misses complaints that appear after delivery.

## Decision

Each execution attempt ends at waiting or completion. A revision or confirmation creates a new linked attempt in the same session. Persist a bounded redacted snapshot so a later negative rating can be reconstructed independently of the sampler.

## Consequences

The local app records attempt duration and links. Its feedback queue persists independently of external telemetry. Remote OTLP hydration must distinguish a genuinely missing trace from an unavailable or unauthorized service.
