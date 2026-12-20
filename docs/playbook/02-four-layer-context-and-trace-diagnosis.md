# 2. Four-layer context and trace diagnosis

Isolate a failure to the smallest context layer that explains it, make one targeted change, and confirm the impact on request composition and latency in the trace. This workflow lets you shrink bloat and diagnose slow turns without guessing across prompts, skills, and tools.

Core implementations live in `app/agents/catalogue.mjs`, `app/runtime/native-provider.mjs`, and `app/runtime/capability-tap.mjs`.

## Isolate the right context layer

| Layer | Source | Change it when |
| --- | --- | --- |
| Role | `role.md` referenced by `agent.json` | Durable purpose, boundaries, or behavior are wrong |
| Workflow | `workflow.steps` in `agent.json` | Step order, confirmation gates, writes, or checks are wrong |
| Skill | Declared `skills/*/SKILL.md` | A reusable procedure needs sharper instructions |
| Reference | Immutable text attachments | Case-specific facts or grounding inputs are missing or wrong |

An Agent Pack declares 1–10 steps. Setting `confirm:true` pauses execution for review. Earlier steps normally write to `drafts`, and final steps write to `outputs`. The catalogue hashes role, skills, and bundle structure into a trusted variant. Attachment bytes are separately SHA-256 bound and rechecked after a trial.

Change one layer per candidate. Avoid patching `role.md` to cover a missing reference or expanding every skill to fix one workflow step. When optimizing a skill, use disjoint train and validation data as described in [chapter 5](05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md).

## Read the five request-composition groups

The Gateway Tap's `requestComposition()` records only `{characters,items}` counts for fixed categories. It never stores request text or credentials.

1. `instructions` — base role and harness instructions.
2. `tools` — serialized tool definitions and their count.
3. Messages — `message:system`, `message:developer`, `message:user`, `message:assistant`, and `message:tool`.
4. Calls and results — `function_call` and `function_call_output`.
5. Other model state — `reasoning`, computer calls/results, and bounded `other` buckets.

The first retained request appears under `tokenEfficiency.firstRequestComposition`. Always compare candidates on the same case and step because a combined total hides which layer grew. Treat character counts as composition evidence. They are not tokenizer counts.

## Fix context bloat before adding judge calls

`app/server/triage.mjs` emits `context_bloat` when an observed tool payload exceeds **16 KiB (16,384 bytes)**. It inspects explicit payload and fed byte counts, tool content, and retained tool-span attributes. Treat this flag as a triage signal. It does not estimate request tokens.

1. Locate the responsible `skill_read`, `read_file`, or trusted extra-tool span.
2. Decide whether the model needed the full payload or a bounded reference.
3. Trim the responsible layer and rerun the same L1 case.
4. Confirm that composition shrank while required facts and cross-turn retention stayed intact.

> [!WARNING]
> Stored diagnostic snapshots are intentionally clipped at 16 KiB and at most 12 children. Clipping affects only the viewer and leaves the size-only Tap composition receipt intact. Never treat a truncated viewer payload as proof of what the model received.

## Attribute TTFT and tail latency separately

The Tap forwards only the active turn's Responses stream and records four timing metrics per attempt.

- `ttftMs` — upstream start to the first `response.output_text.delta` (`null` for tool-only or failed output).
- `elapsedMs` — observed request attempt duration.
- `stepExecutionMs` — application turn durations summed and aggregated by the runner.
- `queueWaitMs` — time spent before machine execution, retained separately in traces.

`latencySummary` reports nearest-rank TTFT p50/p95 and step p50/p95/p99.

| Observed pattern | Likely bottleneck |
| --- | --- |
| Large first-request `instructions` or `tools` | Startup or input work |
| Large `function_call_output` | Repeated tool-context pressure |
| High TTFT with small composition | Factors outside prompt size alone |
| High step p99 with ordinary TTFT | Later turns, tools, or review workflow structure |

Failed attempts keep their telemetry while remaining unable to complete a bill. Protocol fixtures validate these timing fields without establishing live latency.

Continue with executable L1 checks in [chapter 3](03-l1-code-gates-tdd-and-mutation-meta-eval.md).
