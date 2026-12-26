import pkg from '../../package.json' with { type: 'json' };
import { randomBytes } from 'node:crypto';
import { createRedactor } from './redaction.mjs';

export const BAGGAGE_KEYS = Object.freeze(['langfuse.user.id', 'langfuse.session.id', 'langfuse.environment', 'langfuse.version', 'langfuse.trace.metadata.step_id', 'langfuse.trace.metadata.revise_count']);
const whitelist = new Set(BAGGAGE_KEYS);
const ids = () => ({ traceId: randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex') });
function value(item) {
  if (typeof item === 'boolean') return { boolValue: item };
  if (typeof item === 'number' && Number.isFinite(item)) return { doubleValue: item };
  if (Array.isArray(item)) return { arrayValue: { values: item.map(value) } };
  return { stringValue: typeof item === 'object' ? JSON.stringify(item) : String(item) };
}
export function otlpPayload(spans) {
  return { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'eval-trace' } }] }, scopeSpans: [{ scope: { name: 'eval-trace-runtime', version: pkg.version }, spans: spans.map((span) => ({
    traceId: span.traceId, spanId: span.spanId, ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}), name: span.name, kind: 1,
    startTimeUnixNano: String(BigInt(Math.trunc(span.startMs)) * 1000000n), endTimeUnixNano: String(BigInt(Math.trunc(span.endMs)) * 1000000n),
    attributes: Object.entries(span.attributes || {}).map(([key, item]) => ({ key, value: value(item) })), links: span.links || [],
    status: { code: span.status === 'ERROR' ? 2 : 1, message: span.statusMessage || '' },
  })) }] }] };
}
function boundedSnapshot(spans, cap) {
  let selected = spans.map((span) => ({ ...span, attributes: { ...span.attributes } }));
  for (const limit of [2048, 512, 128, 32]) {
    selected = selected.map((span) => ({ ...span, attributes: Object.fromEntries(Object.entries(span.attributes).map(([key, item]) => [key, typeof item === 'string' ? item.slice(0, limit) : item])) }));
    if (Buffer.byteLength(JSON.stringify({ spans: selected })) <= cap) return { spans: selected, truncated: limit !== 2048 };
  }
  return { spans: [{ ...selected[0], attributes: {} }], truncated: true };
}

export function createObservability({ endpoint = null, headers = {}, fetchImpl = fetch, secrets = [], maxQueue = 2048, maxQueueBytes = 8 * 1024 * 1024, maxSpanBytes = 32768, timeoutMs = 4000, flushIntervalMs = 2000, snapshotCapBytes = 16384 } = {}) {
  for (const number of [maxQueue, maxQueueBytes, maxSpanBytes, timeoutMs, snapshotCapBytes]) if (!Number.isSafeInteger(number) || number < 1) throw new TypeError('Invalid observation limits');
  const redactor = createRedactor({ secrets });
  const queue = [];
  const counters = { sent: 0, dropped: 0, failed: 0, queued: 0, queuedBytes: 0 };
  let closing = false, inFlight = null;
  function enqueue(input) {
    let span = redactor.object(input), size = Buffer.byteLength(JSON.stringify(span));
    if (!endpoint || closing) return;
    if (size > maxSpanBytes) {
      const originalBytes = size;
      const payloads = new Set(['langfuse.trace.input', 'langfuse.trace.output', 'langfuse.observation.input', 'langfuse.observation.output', 'tool.raw_arguments', 'gen_ai.reasoning']);
      for (const cap of [8192, 2048, 512, 128, 32]) {
        const attributes = { ...span.attributes, 'payload.truncated': true, 'payload.original_bytes': originalBytes };
        for (const [key, text] of Object.entries(attributes)) if (payloads.has(key) && typeof text === 'string' && Buffer.byteLength(text) > cap) {
          attributes[key] = Buffer.from(text, 'utf8').subarray(0, cap).toString('utf8').replace(/\uFFFD$/, '') + '\n[TRUNCATED PAYLOAD]';
        }
        span = { ...span, attributes }; size = Buffer.byteLength(JSON.stringify(span));
        if (size <= maxSpanBytes) break;
      }
    }
    if (size > maxSpanBytes || size > maxQueueBytes) { counters.dropped++; return; }
    while (queue.length && (queue.length >= maxQueue || counters.queuedBytes + size > maxQueueBytes)) { counters.queuedBytes -= queue.shift().size; counters.dropped++; }
    queue.push({ span, size }); counters.queued = queue.length; counters.queuedBytes += size;
  }
  async function flush() {
    if (inFlight) return inFlight;
    if (!queue.length || !endpoint) return { sent: 0 };
    const batch = queue.splice(0, 128); for (const item of batch) counters.queuedBytes -= item.size; counters.queued = queue.length;
    inFlight = (async () => {
      try {
        const response = await fetchImpl(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(otlpPayload(batch.map((item) => item.span))), signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) { counters.failed += batch.length; return { sent: 0, status: response.status }; }
        const ack = await response.json().catch(() => ({}));
        if (Number(ack.partialSuccess?.rejectedSpans || 0) > 0) { counters.failed += batch.length; return { sent: 0, status: response.status, rejected: true }; }
        counters.sent += batch.length; return { sent: batch.length, status: response.status };
      } catch { counters.failed += batch.length; return { sent: 0, failed: true }; }
      finally { inFlight = null; }
    })();
    return inFlight;
  }
  const timer = endpoint && flushIntervalMs > 0 ? setInterval(() => { void flush(); }, flushIntervalMs) : null;
  timer?.unref();
  function startStep(meta) {
    const identity = ids(), startMs = Date.now(), children = [];
    const attributes = redactor.object(Object.fromEntries(Object.entries({ 'langfuse.user.id': meta.ownerId, 'langfuse.session.id': meta.threadId, 'langfuse.environment': meta.environment || 'production', 'langfuse.version': meta.agentHash || 'unknown', 'langfuse.trace.metadata.step_id': meta.step, 'langfuse.trace.metadata.revise_count': meta.reviseCount || 0 }).filter(([key]) => whitelist.has(key))));
    attributes['langfuse.observation.metadata.step_id'] = String(meta.step);
    attributes['langfuse.observation.metadata.revise_count'] = Number(meta.reviseCount || 0);
    attributes['langfuse.observation.metadata.step'] = String(meta.step);
    attributes['langfuse.observation.metadata.reviseCount'] = Number(meta.reviseCount || 0);
    let ended = false;
    return {
      ...identity,
      setVersion(hash) { if (ended) throw new Error('Observation step ended'); attributes['langfuse.version'] = redactor.text(String(hash)); },
      headers: () => ({ traceparent: `00-${identity.traceId}-${identity.spanId}-01`, baggage: Object.entries(attributes).filter(([key]) => whitelist.has(key)).map(([key, item]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`).join(',') }),
      child(record) { if (ended) return false; const span = { ...record, ...identity, spanId: record.spanId || ids().spanId, parentSpanId: identity.spanId, attributes: { ...attributes, ...record.attributes } }; children.push(redactor.object(span)); enqueue(span); return true; },
      end({ status = 'OK', output = '', error = null } = {}) {
        if (ended) throw new Error('Observation step already ended'); ended = true;
        const endMs = Date.now();
        const root = { ...identity, name: 'workflow-step-execute', startMs, endMs, status, statusMessage: error ? redactor.text(String(error.code || 'STEP_FAILED')) : '',
          links: meta.previousTrace ? [meta.previousTrace] : [], attributes: { ...attributes, 'langfuse.observation.type': 'agent', 'langfuse.trace.input': JSON.stringify(redactor.object(meta.input)), 'langfuse.trace.output': redactor.text(output),
            'langfuse.observation.input': JSON.stringify(redactor.object(meta.input)), 'langfuse.observation.output': redactor.text(output), 'latency.step_exec_ms': endMs - startMs, 'latency.queue_wait_ms': Math.max(0, startMs - (meta.queuedAtMs || startMs)) } };
        enqueue(root);
        return { ...identity, elapsedMs: endMs - startMs, snapshot: boundedSnapshot([redactor.object(root), ...children.slice(0, 12)], snapshotCapBytes) };
      },
    };
  }
  async function hydrate({ traceUrl, ingestUrl, authorization, snapshot, lookupTrace = null, traceApiVerified = false, eventsOnly = false }) {
    if (!snapshot?.spans?.length) throw new Error('Snapshot is required');
    if (lookupTrace) {
      const result = await lookupTrace(snapshot.spans[0].traceId);
      if (result?.verified !== true || !['observations-v2', 'trace-resource'].includes(result.api) || typeof result.exists !== 'boolean') throw Object.assign(new Error('Trace existence lookup was not verified'), { code: 'TRACE_LOOKUP_UNVERIFIED' });
      if (result.exists) return { hydrated: false, reason: 'already-present' };
    } else {
      if (!traceApiVerified || eventsOnly) throw Object.assign(new Error('Legacy trace API is unverified or events_only. Its 404 does not prove absence; use a verified V2 observation lookup.'), { code: 'TRACE_LOOKUP_UNVERIFIED' });
      const lookup = await fetchImpl(traceUrl, { headers: { authorization }, signal: AbortSignal.timeout(timeoutMs) });
      if (lookup.status === 200) return { hydrated: false, reason: 'already-present' };
      if (lookup.status !== 404) throw Object.assign(new Error('Trace lookup failed; hydration was not attempted'), { code: 'TRACE_LOOKUP_FAILED', status: lookup.status });
    }
    const response = await fetchImpl(ingestUrl, { method: 'POST', headers: { authorization, 'content-type': 'application/json', 'x-langfuse-ingestion-version': '4' }, body: JSON.stringify(otlpPayload(redactor.object(snapshot.spans))), signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw Object.assign(new Error('Trace hydration failed'), { code: 'TRACE_HYDRATION_FAILED', status: response.status });
    const ack = await response.json().catch(() => ({}));
    if (Number(ack.partialSuccess?.rejectedSpans || 0) > 0) throw Object.assign(new Error('Trace hydration rejected spans'), { code: 'TRACE_HYDRATION_FAILED' });
    return { hydrated: true };
  }
  return { startStep, enqueue, flush, hydrate, counters, redactor,
    async close() { closing = true; if (timer) clearInterval(timer); await inFlight; while (queue.length) await flush(); } };
}
