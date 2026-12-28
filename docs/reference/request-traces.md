# Follow a request to its receipt

The [request recorder](../../app/observability/request-trace.mjs) produces one complete JSON trace for each incoming message, scheduled continuation or callback. A session groups related requests. A business task can continue in another session. Synchronous agent calls, tools and retries belong under the request that started them.

## Capture a request

Use a fresh session per independent conversation. Reuse the same case ID and trial number across releases for comparison. Give distinct releases separate cohorts and sessions.

```js
import { startRequest } from './app/observability/request-trace.mjs';

const request = startRequest({
  name: 'Store hours', sessionId: 'session-A', businessTaskId: 'task-8',
  input: 'When does River Street open?', receiptRequired: true
});
request.record('profile', { output: { facts: ['River Street', '9 am'] } });
const record = request.record('record', {
  attributes: { operator: 'tail' },
  input: { limit: 1, items: [{ id: 'place', text: 'River Street' }, { id: 'time', text: '9 am' }] },
  output: { ids: ['time'], text: '9 am' }
});
request.record('assemble', { input: { recordId: record.spanId }, output: { text: '9 am today' } });
request.record('delivery', { output: { status: 'sent', text: '9 am today' } });
request.record('assessment', { output: { checks: [{
  id: 'address', dimension: 'facts', label: 'Preserve location', passed: null,
  rule: { kind: 'retain', value: 'River Street' }
}] } });
const body = request.finish({
  total: 1, output: '9 am today',
  evaluation: { series: 'store', caseId: 'opening', topic: 'Hours', cohort: 'A', trial: 1, repeat: 4 }
});
```

This example uses simulated evidence. Send the resulting object to `POST /api/v1/traces` with an authenticated admin or a key with `traces:write`. Supply only the minimum permitted input and output excerpts. Keep credentials, private reasoning and unapproved source material outside the payload.

Use `observe(stage, fields, run, project)` for a measured operation. The operation receives the parent ID for nested calls. The explicit projector determines which output is recorded. Use `record` for pre-existing observations and leave unknown times empty. Close a request only after every measured operation settles.

## Link the chain

| Field | Contract |
|---|---|
| `sessionId`, `businessTaskId` | Stable, non-personal IDs supplied at request start |
| `trigger` | `user`, `system` or `callback`. Never reconstruct a new customer message from an old post. |
| `position`, `previous` | One-based order and the actual preceding `{traceId, spanId}`, typically a receipt. A cross-session callback must link to the same task. |
| `total`, `evaluation` | Optional unless comparing cohorts. Provide the total number of requests in the session and a stable series, case ID, topic, cohort and one-based trial. Use `eligible: false` for separate control cases. |
| `evaluation.origin` | `observed` for new telemetry or `reconstructed` for a projection of earlier evidence |
| `metadata.gates` | Original per-session L1 and L2 outcomes repeated on each request. Preserve missing scores. L3 groups trials by case and cohort. Declare `evaluation.repeat` when starting the batch. Keep it constant and number trials from 1 through the plan. |

Upload complete requests in causal order. A retry of the same normalized snapshot is safe. Appending a child or changing a receipt on a sealed request returns a conflict. The existing incremental HTTP and OTLP formats remain available outside the request contract.

## Read and challenge a finding

`GET /api/v1/traces/{traceId}` includes linked requests, checks, evidence span IDs, diagnostic findings and available replay plans. Filter the trace list by `businessTaskId`, `sessionId`, `series`, `caseId`, `cohort` or `trigger`. `GET /api/v1/diagnostics` lists the available comparisons and the most recent series. Use the returned `dataset` ID to select another comparison. Each comparison is scoped to one producer, capped at 5,000 requests. Incomplete sessions remain unknown.

Trace stages are carried in `attributes.stage`. Keep the actual user input, profile facts, query, ranked candidates, filter reasons, record, context, generation, assembly, policy and delivery separate. Give each attempt its own span. An assembly references its `generationId` and `recordId` in its input. Delivery carries the actual `text`, receipt reference and status (`sent`, `stopped` or `withheld`).

An assessment reports an array of checks with ID, label, dimension and a Boolean or unknown result. Use your own dimension IDs. An optional `category` tells the platform how to interpret each check. The reserved roles are `delivery`, `consent`, `safety`, `intent`, `facts`, `use`, `quality` and `human`. A reserved ID keeps its original role. Literal `retain` and `avoid` rules are recalculated against delivered text. Other checks remain attributed to the supplied evaluator. A missing receipt never proves a correct answer.

Each judge span can declare its `dimensions` and a numeric `scale` with `min` and `max`. Ratings need unique labels and IDs, a score inside the scale and a quote from the delivered answer. Missing trials, duplicate trials and mixed versions cannot establish stability. An omitted plan uses the [platform defaults](../../app/eval/defaults.json).

Send `{spanId, etag, set: {limit: 2}}` from a returned plan to `POST /api/v1/traces/{traceId}/replay`. This read-only operation first reproduces the observed output and then changes one field. It accepts no code, URLs, external tools or model requests.

| Operator | Captured fields | Single change |
|---|---|---|
| `tail` | Ordered items with ID and text, limit, optional separator, observed IDs and joined text | Keep a different number of recent items |
| `select` | Ranked IDs with comparison keys, existing keys, limit, deduplication order and selected IDs | Remove existing content first or last |
| `containsAny` | Actual text, literal terms and observed Boolean result | Prefix one of those terms to probe sensitivity |

Missing, clipped, masked or contradictory operator evidence blocks replay. A reproduced transformation establishes only that local effect. A transport failure locates a boundary. A competing explanation remains a hypothesis until independently tested. These findings do not grant approval to release a version or label a regression case.

## Score a delivered reply locally

Open a sealed request in **Traces → L2 → Judge this reply locally** as an administrator. Enable this action by pointing [the server setting](env-and-config.md#local-request-scoring) at a JSON file. Replace the model and revision below with the installed name and full digest from your local Ollama `/api/tags`. Keep the file outside Git.

```json
{
  "port": 11434,
  "model": "installed-model:local",
  "revision": "<64 lowercase hex digits>",
  "rubric": "reply-quality-v1",
  "max": 2,
  "dimensions": [
    {"id": "task", "criterion": "Answer every part of the last request.", "threshold": 2},
    {"id": "context", "criterion": "Respect prior corrections and constraints.", "threshold": 2}
  ]
}
```

Supply 1–8 distinct dimensions and an integer maximum of 1–10. Each threshold must be between 1 and that maximum. Changing the profile requires a server restart. The server calls only its loopback port, checks the installed digest before and after inference, and never pulls a model. Enable it only for material cleared for the local service.

For an integration, get `evaluation.evidenceHash` from the trace and send `{"evidenceHash":"…"}` to `POST /api/v1/traces/{traceId}/judge` using an admin session. The server builds the input from the conversation through this turn, matching excerpts and the delivered reply. Each score identifies an exact segment of that reply. All dimensions must reach their thresholds. Inspect `evaluation.gates[1].receipt` for scores, excerpts, comments, delivery span, model identity, timestamps, input and output digests and usage.

Retries return the same receipt. An existing external vote or a different profile cannot be replaced. A missing delivery, stale binding, invalid vote or changed model leaves the layer unscored. Each captured vote is diagnostic evidence only. A separate blind review and calibration are needed for claims about judge accuracy.

## Score recorded conversations

Run `node scripts/assess-conversations.mjs profile.json < batch.json` to audit recorded responses offline. Keep the profile under operator control. It sets the topics, rule checks, scoring dimensions, scale, reviewer count and trial plan. The [example profile](../../examples/consultation/evaluation.json) shows how to give a failed prerequisite a specific meaning.

The batch supplies `reviewers`, `rows` and optional human `annotations`. Bind each review to the input hash from [the evaluator](../../app/eval/conversations/batch.mjs) before saving it. The [test fixture](../../tests/conversation-profiles.test.mjs) shows a complete batch with a custom scale. The result contains session checks, supporting evidence and label agreement for diagnosis. Changing the profile invalidates old review receipts.

## Compare real generation attempts

Open **Traces → Root causes**. Filter to matching inputs to inspect different answers under the same recorded conditions. A match needs different call receipts, the same producer, series, cohort, case, version hash and turn, a different delivered result, and differing business checks. The index compares model name, instruction, settings and input fingerprints, assembly prefix and suffix, and the assessment version and check definitions. Unrecorded settings, nondeterminism and evaluator mistakes may still explain the divergence.

Report separate paired model calls only when you have both observations. The pair is an imported diagnostic attachment included when sealing a request. It does not create another user turn, change the answer score or run a model on the server.

- Record a generation span with model name plus attributes for receipt, instructions, settings and payload. The last three are SHA-256 hex digests. Compute the payload digest over UTF-8 bytes of JSON.stringify on the input object. Keep object keys in their original order.
- Attach a later contrast span with the paired_generation operator. Supply a safe input object, the source writer ID, one field to replace, its replacement, ordered criteria and the evaluator digest. Omit the attachment if the object cannot be safely disclosed.
- Supply control and variant results with distinct receipts. Both must match the model, settings, instructions and evaluator. The server verifies both input digests. A scored result needs text and a Boolean check per criterion. A blocked attempt needs a reason and no draft or checks.

See the [executable examples](../../tests/trace-contrasts.test.mjs). A matching pair verifies consistency of reported inputs. It cannot certify provider identity, label accuracy or a causal improvement in a conversation.
