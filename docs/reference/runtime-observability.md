# Runtime and observation contracts

This reference defines the runtime, proxy, redaction, trial, and authentication contracts used to capture verifiable execution evidence from native and external runs.

## Native provider

Implementation lives in [native-provider.mjs](../../app/runtime/native-provider.mjs).

`createNativeProvider(options)` accepts a trusted gateway base URL/key, model, runtime data directory, optional fast model/rates, version catalog, and observation bridge. It returns `generate`, `resetOwner`, `runtimeInfo`, `close`, `mode`, `evidenceMode`, `sandbox`, and `availableVariants`.

- Required `generate` fields are authenticated `ownerId`, application `threadId`, `taskId`, `step`, prompt, revision, and immutable attachments.
- Optional `generate` fields are `scene`, `variant`, `reviseCount`, `queuedAtMs`, `previousTrace`, and `signal`.
- The returned result contains text, actual completed tool calls, usage, observation snapshot, native thread/turn IDs, version hash, selected model, and model source.

| Field | Meaning | Missing-data behavior |
| --- | --- | --- |
| `usage.inputTokens` | Observed gateway input tokens | Reject missing/invalid counts |
| `usage.cachedInputTokens` | Cached subset of input | Must not exceed input |
| `usage.outputTokens` | Observed output tokens | Reject missing/invalid counts |
| `usage.reasoningTokens` | Reasoning subset of output | Must not exceed output |
| `usage.generationCount` | Tap-observed upstream request attempts in this native step | Counts forwarded requests, including failed streams; absent without a receipt |
| `usage.telemetry.requests[]` | Per-request index, terminal status, TTFT, elapsed time and composition | A failed request can have null TTFT and no billed tokens |
| `usage.estimatedCost` | Tokens multiplied by configured rates | `null` when unpriced |
| `usage.currency` | Currency of all configured rates | `null` when unpriced |
| `usage.source` | `live-model` or explicit protocol fixture | Never inferred from HTTP success |
| `usage.pricingSource` | `configured-model-rates` or reason unavailable | Fallback pricing is not guessed |
| `usage.variant` | Trusted resolved native version | Required in live eval evidence |
| `selectedModel` | Actual requested scene model | Unknown scene rejected |

Rates are per million tokens. Cost equals `(uncached_input × input_rate + cached_input × cached_rate + output × output_rate) / 1,000,000`. A fallback model needs its own pricing, and the current adapter leaves it unpriced.

The Tap accepts standard Responses usage counts. Complete configured rates produce an estimated cost, while incomplete rates leave cost unavailable. Request fields cannot choose pricing provenance.

## Capability Tap

Implementation lives in [capability-tap.mjs](../../app/runtime/capability-tap.mjs).

| Limit | Default | Failure |
| --- | --- | --- |
| Request/decompressed JSON | 1 MiB | `413 TAP_BODY_TOO_LARGE` or invalid compressed request |
| One pending SSE frame | 1 MiB | Stream destroyed; error span |
| Concurrent upstream requests | 4 | `503 TAP_BUSY` |
| Upstream duration | 180 seconds | Abort; `504 TAP_ABORTED` before headers |

Only `POST /rt/<capability>/v1/responses` is forwarded. Both the path capability and the bearer runtime key must match. Binding requires the exact native thread and turn, and stale unbind functions cannot revoke a newer binding.

The parent generates forwarded headers for content type, stream accept type, real gateway authorization, and trusted W3C trace context. Client-supplied identity and tracing headers are dropped. Redirects are rejected, and gzip requests have a decompressed-byte cap. The fixed `User-Agent` is `eval-trace/0.2.0`. Parent-owned trace context binds the request to the active turn without accepting client-spoofed headers.

### Request accounting and composition

TTFT measures the first visible output-text delta, and tool-only generations report it as unavailable. Token subsets are checked for valid bounds. Missing, failed, and incomplete completion frames never become successful generations.

Each accepted request receives a one-based `requestIndex` within its native turn before upstream forwarding. `status` becomes `completed` only after a valid completion frame, while rejected or broken streams remain `failed`. `elapsedMs` covers the observed attempt, and `ttftMs` stays `null` until an output-text delta appears.

The native provider counts all request receipts and prices only valid completed usage. On a failed step, `observedUsage` keeps the received request count, telemetry, and completed token subsets with `accountingComplete: false`, `priced: false`, `estimatedCost: null`, and any measured amount in `observedCost`. A later successful retry does not make the earlier failed request's bill complete, and a recovered step retains the same incomplete accounting state.

`composition` contains `instructions` and `tools` as `{characters,items}`, plus `input` categories such as `message:user`, `message:assistant`, and `function_call_output` with the same counts. Characters measure the string instructions or serialized JSON request component, and tool entries count top-level definitions. Unknown input types and roles become `other`, and their values never become keys. The Tap stores no request text, tool definitions, tool results, or credentials in this receipt.

## Choose the evidence source

Native and external runs can send redacted OTLP/HTTP JSON spans through the project's [observability bridge](../../app/observability/bridge.mjs). An optional [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) can forward them to [Langfuse](https://langfuse.com/docs/observability/overview). Check [receiver configuration](env-and-config.md) and delivery counters before claiming successful ingestion.

The [acquisition simulation](acquisition-campaign.md) maintains its own causal event ledger. An imported journey's local trace ID correlates the review task with agent decisions, channel receipts, and diagnoses. It does not imply a matching remote trace or provider-internal span.

## Redaction and export

Implementations live in [redaction.mjs](../../app/observability/redaction.mjs) and [bridge.mjs](../../app/observability/bridge.mjs).

| Boundary | Limit | Behavior |
| --- | --- | --- |
| Nested object depth | 32 | Replace deeper content with a marker |
| Custom secret length | 8192 characters | Reject invalid configuration |
| Unresolved stream segment | 16384 characters | Mask overflow and consume its continuation |
| Export queue | 2048 spans / 8 MiB | Drop oldest records; increment counters |
| Individual queued span | 32768 bytes | Clip known IO payloads; retain causal metadata |
| Export batch | 128 spans | Separate asynchronous request |
| Export timeout | 4 seconds | Count failed records |
| Stored snapshot | 16384 bytes / at most 12 children | Clip attributes; mark truncation |

Snapshots are compact diagnostic summaries and do not serve as lossless full payload archives.

- Oversize input, output, raw-argument, and reasoning attributes are clipped at UTF-8 boundaries with `payload.truncated` and `payload.original_bytes` markers. Latency, token counts, and causal IDs stay intact, and irreducibly oversized metadata is still rejected.
- Inline image data URIs become SHA-256 references with decoded byte counts.
- Cycles and sensitive object keys are masked, and exception causes are traversed safely.
- Streaming cursors refer to raw input and bypass shortened masked text.
- Root spans carry `langfuse.observation.input/output` and observation metadata `step`/`reviseCount`, alongside legacy aliases. Generation and controlled read-tool spans also carry observation IO, including redacted input, output, and tool arguments. Tests check those keys for nonempty input/output and actual redaction markers, because an absent secret in an empty field provides no redaction evidence. The size-only evaluation telemetry receipt is separate from these diagnostic spans.

### Delivery counters and ingestion checks

The exporter reports `sent`, `failed`, `dropped`, `queued`, and `queuedBytes`. Failed batches are counted without being reported as sent.

- Legacy trace-resource lookup requires explicit verified support and `eventsOnly=false` before interpreting `404` as absence. An unsupported `events_only` legacy route may return `404` for existing traces, so it is rejected by default.
- A trusted V2 adapter may supply `lookupTrace(traceId)` returning `{api:'observations-v2',verified:true,exists:boolean}`. Only verified absence permits ingestion.
- Authentication or service failures never prove absence. OTLP partial rejection also counts as a failure.
- When configured, the parent exporter sends `OTEL_INGEST_TOKEN` as bearer authorization. That token is added to redaction secrets and never enters the native child environment. The Collector-to-Langfuse credential is separate, and an authenticated receiver prevents tenant processes from posting forged observation payloads directly.

## Isolated evaluation trials

An administrator creates a fresh trial account with `POST /admin/eval-trials`. The runner uses those temporary credentials for one workflow, then deletes the account with `DELETE /admin/eval-trials/:username`. The server refuses deletion while work is active.

Each account gets a separate workspace. Only a trial account may send `x-eval-agent-variant` for a loaded version, and the header is bound to the task before queueing and reported in usage.

## Native authentication

On loopback, replay and native mode seed `alice`, `bob`, and `admin` with `local-demo`. A non-loopback native or external bind requires `APP_ADMIN_PASSWORD` of 16–512 characters and seeds no demo users. Bearer tokens are scoped to authenticated server identities, and owner IDs supplied in request bodies cannot grant access.
