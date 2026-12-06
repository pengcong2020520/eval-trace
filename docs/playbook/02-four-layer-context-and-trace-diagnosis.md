# 2. Four-layer context and trace diagnosis

Goal: change the smallest context layer that explains a failure, then verify its effect on request size and latency. Implementations: `app/agents/catalogue.mjs`, `app/runtime/native-provider.mjs`, and `app/runtime/capability-tap.mjs`.

## Separate the four context layers

| Layer | Source | Change it when |
| --- | --- | --- |
| Role | `role.md` referenced by `agent.json` | Durable purpose, boundaries, or behavior are wrong |
| Workflow | `workflow.steps` in `agent.json` | Step order, confirmation gates, writes, or checks are wrong |
| Skill | Declared `skills/*/SKILL.md` | A reusable procedure needs sharper instructions |
| Reference | Immutable text attachments | Case-specific facts or grounding inputs are missing or wrong |

A pack declares 1–10 steps. `confirm:true` pauses for review; final steps normally write `outputs`, while earlier steps write `drafts`. The catalogue hashes role, skills, and bundle structure into a trusted variant. Attachment bytes are separately SHA-256 bound and rechecked after a trial.

Change one layer per candidate. Do not patch a role instruction to compensate for a missing reference, or inflate every skill to fix one workflow step. Use [chapter 5](05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md) to optimize a skill only on disjoint train/validation data.

## Read the five practical request-composition groups

The Gateway Tap's `requestComposition()` records only `{characters,items}` for fixed categories, never request text or credentials:

1. `instructions`: base role and harness instructions.
2. `tools`: serialized tool definitions and their count.
3. Messages: `message:system`, `message:developer`, `message:user`, `message:assistant`, and `message:tool`.
4. Calls and results: `function_call` and `function_call_output`.
5. Other model state: `reasoning`, computer calls/results, and bounded `other` buckets.

The first retained request appears as `tokenEfficiency.firstRequestComposition`. Compare candidates on the same case and step; a total alone cannot identify which layer grew. Character counts are composition evidence, not tokenizer counts.

## Detect context bloat before buying another judge call

`app/server/triage.mjs` marks `context_bloat` when an observed tool payload exceeds **16 KiB (16,384 bytes)**. It checks explicit payload/fed byte counts, tool content, and retained tool-span attributes. This is a triage signal, not a request-token estimate.

When it fires:

1. Locate the responsible `skill_read`, `read_file`, or trusted extra-tool span.
2. Decide whether the model needed the whole payload or a bounded reference.
3. Reduce the relevant layer, then rerun the same L1 case.
4. Confirm that composition shrank without dropping required facts or cross-turn retention.

Stored diagnostic snapshots are intentionally clipped at 16 KiB and at most 12 children. Clipping affects the viewer, not the size-only Tap composition receipt. Never treat a truncated viewer payload as proof of what the model received.

## Attribute TTFT and tail latency separately

The Tap forwards only the active turn's Responses stream and records each attempt:

- `ttftMs`: upstream start to the first `response.output_text.delta`; null for tool-only or failed output.
- `elapsedMs`: the observed request attempt duration.
- `stepExecutionMs`: application turn durations summed and aggregated by the runner.
- `queueWaitMs`: time before machine execution, retained separately in traces.

`latencySummary` reports nearest-rank TTFT p50/p95 and step p50/p95/p99. A large first-request `instructions` or `tools` component suggests startup/input work; large `function_call_output` suggests repeated tool-context pressure; high TTFT with small composition points away from prompt size alone; high step p99 with ordinary TTFT points to later turns, tools, or review workflow structure.

Failed attempts retain telemetry but cannot complete a bill. Protocol fixtures validate these fields without establishing live latency. Continue with executable L1 checks in [chapter 3](03-l1-code-gates-tdd-and-mutation-meta-eval.md).
