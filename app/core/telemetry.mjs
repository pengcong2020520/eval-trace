import { isObject, json, parse, reject, requireValue } from './contracts.mjs';
import { normalizeMessages } from './replay-input.mjs';

export const MAX_PAYLOAD = 32 * 1024;
const MAX_BATCH = 2048;
const string = (s, max = 256) => typeof s === 'string' && s ? s.slice(0, max) : null;
const numeric = n => (typeof n === 'number' || typeof n === 'string' && n.trim()) &&
  Number.isFinite(+n) && +n >= 0 && +n <= Number.MAX_SAFE_INTEGER ? +n : null;
const count = n => Number.isSafeInteger(numeric(n)) ? Number(n) : null;
const structured = value => typeof value === 'string' && /^[\s]*[[{]/.test(value) ? parse(value, value) : value;
const byteLength = value => Buffer.byteLength(json(value ?? null));

function anyValue(value, depth) {
  requireValue(depth < 24 && isObject(value), 'INVALID_OTLP_VALUE');
  if (value.arrayValue) return list(value.arrayValue.values).map(child => anyValue(child, depth + 1));
  if (value.kvlistValue) return attributes(value.kvlistValue.values, depth + 1);
  if (value.bytesValue != null) return '[BINARY_OMITTED]';
  for (const key of ['stringValue','intValue','doubleValue','boolValue']) {
    if (['string','number','boolean'].includes(typeof value[key])) return value[key];
  }
  return null;
}
function list(value) {
  requireValue(value == null || Array.isArray(value), 'INVALID_OTLP_ARRAY');
  return value ?? [];
}
function attributes(entries, depth = 0) {
  return Object.fromEntries(list(entries).map(entry => {
    requireValue(isObject(entry) && typeof entry.key === 'string', 'INVALID_OTLP_ATTRIBUTE');
    return [entry.key, anyValue(entry.value ?? {}, depth)];
  }));
}
function milliseconds(nanos) {
  if (nanos == null) return null;
  requireValue(/^\d{1,20}$/.test(String(nanos)), 'INVALID_OTLP_TIME');
  return Number(BigInt(nanos) / 1000000n);
}
function otlpId(value, length) {
  requireValue(typeof value === 'string' && value.length === length && /^[\da-f]+$/i.test(value) && !/^0+$/.test(value), 'INVALID_OTLP_ID');
  return value.toLowerCase();
}

export function otlpBatch(input) {
  const spans = [];
  let sharedBytes = 0;
  for (const group of list(input.resourceSpans)) {
    requireValue(isObject(group), 'INVALID_OTLP_GROUP');
    const resource = attributes(group.resource?.attributes);
    const size = byteLength(resource);
    for (const scope of list(group.scopeSpans)) {
      requireValue(isObject(scope), 'INVALID_OTLP_SCOPE');
      for (const raw of list(scope.spans)) {
        sharedBytes += size;
        if (spans.length >= MAX_BATCH || sharedBytes > 8 * 1024 * 1024) reject(413, 'TRACE_BATCH_TOO_LARGE');
        requireValue(isObject(raw), 'INVALID_OTLP_SPAN');
        spans.push({
          traceId: otlpId(raw.traceId, 32), spanId: otlpId(raw.spanId, 16),
          parentSpanId: raw.parentSpanId ? otlpId(raw.parentSpanId, 16) : null, name: raw.name,
          startMs: milliseconds(raw.startTimeUnixNano), endMs: milliseconds(raw.endTimeUnixNano),
          status: raw.status?.code === 2 ? 'ERROR' : raw.status?.code === 1 ? 'OK' : 'UNSET',
          statusMessage: raw.status?.message, attributes: { ...resource, ...attributes(raw.attributes) },
          links: list(raw.links).map(link => {
            requireValue(isObject(link), 'INVALID_OTLP_LINK');
            return { traceId: otlpId(link.traceId, 32), spanId: otlpId(link.spanId, 16), attributes: attributes(link.attributes) };
          }),
          events: list(raw.events).map(event => {
            requireValue(isObject(event), 'INVALID_OTLP_EVENT');
            return { name: event.name, timeMs: milliseconds(event.timeUnixNano), attributes: attributes(event.attributes) };
          }),
        });
      }
    }
  }
  return spans;
}

export function httpBatch(input) {
  const spans = input.spans ?? [input];
  requireValue(Array.isArray(spans) && spans.length > 0 && spans.length <= MAX_BATCH, 'INVALID_SPANS');
  // Do not copy trace-level I/O onto every child.
  const root = spans.find(span => isObject(span) && !span.parentSpanId);
  return spans.map(span => {
    requireValue(isObject(span), 'INVALID_SPAN');
    requireValue(!input.traceId || !span.traceId || span.traceId === input.traceId, 'TRACE_ID_MISMATCH');
    if (span !== root || span === input) return { ...span, traceId: span.traceId ?? input.traceId };
    const { spans: ignored, ...trace } = input;
    return { ...trace, ...span };
  });
}

// Preserve valid JSON at the cap, even for multibyte and heavily escaped text.
function clipped(value, limit) {
  if (byteLength(value) <= limit) return value;
  const source = typeof value === 'string' ? value : json(value);
  let low = 0, high = Math.min(source.length, limit);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (byteLength(source.slice(0, mid) + '…') <= limit) low = mid;
    else high = mid - 1;
  }
  return source.slice(0, low).replace(/[\uD800-\uDBFF]$/, '') + '…';
}
function payload(input, output, attrs, links) {
  const bytes = byteLength([input,output,attrs,links]);
  if (bytes <= MAX_PAYLOAD) return { input, output, attributes: attrs, links, bytes, truncated: 0 };
  const subset = {};
  let remaining = 3970;
  for (const [k,v] of Object.entries(attrs)) {
    const length = byteLength([k,v]);
    if (length <= remaining) { subset[k] = v; remaining -= length; }
  }
  const boundedLinks = byteLength(links) <= 1024 ? links : [];
  const budget = MAX_PAYLOAD - byteLength([subset,boundedLinks]) - 32;
  const first = Math.max(Math.floor(budget/2), budget - byteLength(output));
  const short = clipped(input, first);
  return { input: short, output: clipped(output, budget - byteLength(short)), attributes: subset, links: boundedLinks, bytes, truncated: 1 };
}

function operation(value, attrs) {
  const name = String(value ?? '').toLowerCase();
  if (/retriev|vector|search/.test(name)) return 'retrieval';
  if (/tool|function/.test(name)) return 'tool';
  if (/guardrail/.test(name)) return 'guardrail';
  if (/agent|workflow|chain/.test(name)) return 'agent';
  if (/generation|llm|chat|completion|embedding|inference/.test(name) || attrs['gen_ai.response.model']) return 'generation';
  return name === 'event' ? 'event' : 'span';
}

function documents(attrs) {
  const docs = new Map();
  for (const [k,v] of Object.entries(attrs)) {
    const match = /^retrieval\.documents\.(\d+)\.document\.(content|id|score|metadata)$/.exec(k);
    if (match) {
      if (!docs.has(match[1])) docs.set(match[1], {});
      docs.get(match[1])[match[2]] = structured(v);
    }
  }
  return docs.size ? Array.from(docs.values()) : null;
}

function eventScores(events) {
  return events.filter(event => event?.name === 'gen_ai.evaluation.result').slice(0, 32).map(event => {
    const attrs = event.attributes ?? {};
    const value = attrs['gen_ai.evaluation.score.value'];
    return {
      name: string(attrs['gen_ai.evaluation.name']) ?? 'external',
      value: typeof value === 'number' && Number.isFinite(value) ? value : null,
      label: string(attrs['gen_ai.evaluation.score.label']),
      explanation: string(attrs['gen_ai.evaluation.explanation'], 512),
    };
  }).filter(score => score.value !== null || score.label);
}

export function normalize(raw, redactor) {
  const span = redactor.object(raw);
  if (span.metadata?.requestTrace != null) requireValue(byteLength(span.metadata)<=4096, 'REQUEST_METADATA_TOO_LARGE');
  for (const id of [span.traceId,span.spanId,...(span.parentSpanId ? [span.parentSpanId] : [])]) {
    requireValue(typeof id === 'string' && /^[\w:.@-]{1,160}$/.test(id), 'INVALID_TRACE_OR_SPAN_ID');
  }
  requireValue(span.parentSpanId !== span.spanId, 'SELF_PARENT_SPAN');
  const a = isObject(span.attributes) ? span.attributes : {};
  const events = Array.isArray(span.events) ? span.events : [];
  for (const key of Object.keys(a)) {
    if (/(?:^|\.)(?:reasoning|thinking|chain_of_thought|reasoning_content)$/i.test(key)) delete a[key];
    else {
      const value=redactor.object(structured(a[key]));
      a[key]=['gen_ai.input.messages','gen_ai.output.messages'].includes(key)?normalizeMessages(value):value;
    }
  }
  const kind = operation(span.kind ?? a['openinference.span.kind'] ?? a['langfuse.observation.type'] ?? a['gen_ai.operation.name'], a);
  const input = span.input ?? a['gen_ai.input.messages'] ?? a['gen_ai.tool.call.arguments'] ?? a['tool.parameters']
    ?? a['input.value'] ?? a['langfuse.observation.input'] ?? a['langfuse.trace.input'] ?? a['gen_ai.prompt'] ?? null;
  const output = span.output ?? a['gen_ai.output.messages'] ?? a['gen_ai.tool.call.result'] ?? a['retrieval.documents']
    ?? a['gen_ai.retrieval.documents'] ?? a['output.value'] ?? a['langfuse.observation.output'] ?? a['langfuse.trace.output']
    ?? a['gen_ai.completion'] ?? (kind === 'retrieval' ? documents(a) : null);
  // Duration-only events can be inspected but cannot be placed on a wall
  // clock. Using ingestion time as a start would inflate old trace durations.
  const startMs = numeric(span.startMs);
  const recordedDuration = numeric(span.elapsedMs);
  const endMs = numeric(span.endMs) ?? (startMs==null || recordedDuration==null ? null : startMs+recordedDuration);
  const invalid = startMs!=null && endMs!=null && endMs<startMs;
  if (startMs==null || invalid) a['timing.unavailable'] = true;
  const elapsedMs = invalid ? null : startMs==null || endMs==null ? recordedDuration : endMs-startMs;
  const seconds = numeric(a['gen_ai.response.time_to_first_chunk']);
  const ttftMs = numeric(span.ttftMs ?? a['latency.ttft_ms'] ?? a['gen_ai.ttft_ms']) ?? (seconds == null ? null : Math.round(seconds * 1000));
  const decodeMs = numeric(span.decodeMs) ?? (ttftMs == null || elapsedMs == null || elapsedMs < ttftMs ? null : elapsedMs - ttftMs);
  const status = String(span.status || 'OK').toUpperCase();
  const usage = span.usage || {};
  const currency = string(span.costCurrency ?? usage.currency ?? a['cost.currency'], 8);
  const info = {
    traceId: span.traceId, spanId: span.spanId, parentSpanId: span.parentSpanId || null,
    name: string(span.name ?? a['gen_ai.tool.name'] ?? a['tool.name'] ?? a['gen_ai.operation.name']) ?? kind,
    kind, status: ['ERROR','FAILED'].includes(status) ? 'ERROR' : status === 'UNSET' ? 'UNSET' : 'OK',
    statusMessage: string(span.statusMessage, 1024), startMs, endMs, elapsedMs, ttftMs, decodeMs,
    inputTokens: count(span.inputTokens ?? usage.inputTokens ?? a['gen_ai.usage.input_tokens'] ?? a['llm.token_count.prompt']),
    cachedInputTokens: count(span.cachedInputTokens ?? usage.cachedInputTokens ?? a['gen_ai.usage.cache_read.input_tokens'] ?? a['gen_ai.usage.cached_input_tokens'] ?? a['llm.token_count.prompt_details.cache_read']),
    outputTokens: count(span.outputTokens ?? usage.outputTokens ?? a['gen_ai.usage.output_tokens'] ?? a['llm.token_count.completion']),
    reasoningTokens: count(span.reasoningTokens ?? usage.reasoningTokens ?? a['gen_ai.usage.reasoning.output_tokens'] ?? a['gen_ai.usage.reasoning_tokens'] ?? a['llm.token_count.completion_details.reasoning']),
    costAmount: numeric(span.costAmount ?? usage.estimatedCost ?? a['cost.amount'] ?? a['gen_ai.usage.cost']),
    costCurrency: ['CNY','USD'].includes(currency) ? currency : null, costSource: string(span.costSource ?? usage.source ?? a['cost.source']),
    fedBytes: count(span.fedBytes ?? a['payload.fed_bytes']),
    model: string(span.model ?? a['gen_ai.response.model'] ?? a['gen_ai.request.model'] ?? a['llm.model_name'] ?? a['langfuse.observation.model.name'] ?? a['langfuse.observation.model']),
    sessionId: string(span.sessionId ?? a['session.id'] ?? a['gen_ai.conversation.id'] ?? a['langfuse.session.id']),
    environment: string(span.environment ?? a['deployment.environment.name'] ?? a['langfuse.environment']),
    agentId: string(span.agentId ?? a['gen_ai.agent.id'] ?? a['gen_ai.agent.name'] ?? a['service.name']),
    agentVersion: string(span.agentVersion ?? a['gen_ai.agent.version'] ?? a['langfuse.version'] ?? a['service.version']),
    agentHash: string(span.agentHash), parentTraceId: string(span.parentTraceId),
    queueWaitMs: numeric(span.queueWaitMs ?? a['latency.queue_wait_ms']), errorCode: string(span.errorCode ?? a['error.type']),
    traceStatus: ['WAITING','CANCELLED'].includes(status) ? status.toLowerCase() : null,
    tags: Array.isArray(span.tags) ? span.tags.filter(t => typeof t === 'string').slice(0,32).map(t => t.slice(0,96)) : [],
    metadata: isObject(span.metadata) && byteLength(span.metadata) <= 4096 ? span.metadata : {},
    scores: eventScores(events),
  };
  // Mapped values live in input/output only. Avoid storing large copies twice.
  for (const key of Object.keys(a)) {
    if (a[key] === input || a[key] === output || key.startsWith('retrieval.documents.')) delete a[key];
  }
  if (events.length) a.events = events;
  const data = payload(redactor.object(structured(input)), redactor.object(structured(output)), a, Array.isArray(span.links) ? span.links : []);
  if (span.truncated) data.truncated = 1;
  return { ...info, ...data };
}
