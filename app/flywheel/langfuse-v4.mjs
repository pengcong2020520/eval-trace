import { identifier, number, snapshotJson } from '../data/contracts.mjs';

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', 'langfuse-web', 'collector']);
function problem(code, { status, permanent = false } = {}) {
  return Object.assign(new Error(code), { code, ...(status ? { status } : {}), permanent });
}
function endpoint(input) {
  let url;
  try { url = new URL(input); } catch { throw problem('INVALID_LANGFUSE_CONFIGURATION', { permanent: true }); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || (url.protocol === 'http:' && !localHosts.has(url.hostname))) throw problem('INVALID_LANGFUSE_CONFIGURATION', { permanent: true });
  return url.href.replace(/\/$/, '');
}
function traceIdentifier(input) {
  if (typeof input !== 'string' || !/^[a-f0-9]{32}$/.test(input)) throw problem('INVALID_TRACE_ID', { permanent: true });
  return input;
}

/** Langfuse v4 observations are authoritative. Queue reads make response-loss retries safe;
 * Langfuse does not deduplicate its item POST by Idempotency-Key. One active dispatcher is
 * still required across processes because the upstream has no atomic create-if-absent API. */
export function createLangfuseV4Transport({ baseUrl, basicAuth, observability, ingestUrl, ingestToken, annotationQueueId, fetchImpl = globalThis.fetch, timeoutMs = 5000, maxQueuePages = 1000 }) {
  const base = endpoint(baseUrl), ingest = endpoint(ingestUrl);
  if (typeof basicAuth !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(basicAuth) || !basicAuth || typeof ingestToken !== 'string' || !ingestToken || /[\r\n]/.test(ingestToken) || typeof observability?.hydrate !== 'function' || typeof fetchImpl !== 'function') throw problem('INVALID_LANGFUSE_CONFIGURATION', { permanent: true });
  identifier(annotationQueueId, 'ANNOTATION_QUEUE');
  number(timeoutMs, { min: 100, max: 30000, integer: true });
  number(maxQueuePages, { min: 1, max: 1000, integer: true });
  const pending = new Map();
  async function request(route, options = {}) {
    let response;
    try { response = await fetchImpl(`${base}${route}`, { ...options, headers: { authorization: `Basic ${basicAuth}`, 'content-type': 'application/json', ...options.headers }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' }); }
    catch { throw problem('TELEMETRY_TRANSPORT_FAILED'); }
    if (response.status !== 200) throw problem(`TELEMETRY_HTTP_${response.status}`, { status: response.status, permanent: response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status) });
    try { return await response.json(); } catch { throw problem('TELEMETRY_RESPONSE_INVALID'); }
  }
  async function traceExists(traceId) {
    traceIdentifier(traceId);
    const filter = JSON.stringify([{ type: 'string', column: 'traceId', operator: '=', value: traceId }]);
    const result = await request(`/api/public/v2/observations?limit=1&fields=core,io&filter=${encodeURIComponent(filter)}`);
    if (!Array.isArray(result?.data) || result.data.some(span => span?.traceId !== traceId || typeof span.id !== 'string') || (!result.data.length && result.meta?.cursor)) throw problem('TRACE_LOOKUP_UNVERIFIED');
    return result.data.length > 0;
  }
  async function findQueueItem(traceId) {
    for (let page = 1; page <= maxQueuePages; page++) {
      const result = await request(`/api/public/annotation-queues/${encodeURIComponent(annotationQueueId)}/items?page=${page}&limit=100`);
      const meta = result?.meta;
      if (!Array.isArray(result?.data) || !Number.isSafeInteger(meta?.totalPages) || meta.totalPages < 0 || meta.page !== page || meta.limit !== 100 || !Number.isSafeInteger(meta.totalItems) || meta.totalItems < 0 || meta.totalPages !== Math.ceil(meta.totalItems / 100) || result.data.length !== Math.min(100, Math.max(0, meta.totalItems - (page - 1) * 100)) || result.data.some(item => typeof item?.id !== 'string' || item.queueId !== annotationQueueId || typeof item.objectId !== 'string' || !['TRACE', 'OBSERVATION'].includes(item.objectType))) throw problem('ANNOTATION_LOOKUP_UNVERIFIED');
      if (result.data.some(item => item.objectId === traceId && item.objectType === 'TRACE')) return true;
      if (page >= meta.totalPages) return false;
    }
    throw problem('ANNOTATION_LOOKUP_LIMIT');
  }
  return {
    traceExists,
    async hydrate(snapshot) {
      try { snapshotJson(snapshot); } catch (error) { throw problem(error.code || 'SNAPSHOT_INVALID', { permanent: true }); }
      if (!Array.isArray(snapshot.spans) || !snapshot.spans.length) throw problem('SNAPSHOT_INVALID', { permanent: true });
      const traceId = traceIdentifier(snapshot.spans[0].traceId);
      if (snapshot.spans.some(span => span.traceId !== traceId || !/^[a-f0-9]{16}$/.test(span.spanId || '') || !Number.isFinite(span.startMs) || !Number.isFinite(span.endMs) || span.startMs < 0 || span.endMs < span.startMs)) throw problem('SNAPSHOT_INVALID', { permanent: true });
      // Recheck immediately before ingestion; errors never become absence.
      let result;
      try { result = await observability.hydrate({ snapshot, ingestUrl: ingest, authorization: `Bearer ${ingestToken}`, lookupTrace: async id => ({ verified: true, api: 'observations-v2', exists: await traceExists(id) }) }); }
      catch (error) { throw problem(/^[A-Z0-9_]{1,80}$/.test(error.code || '') ? error.code : 'TRACE_HYDRATION_FAILED', { permanent: !!error.permanent || error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status) }); }
      if (result?.hydrated === true || (result?.hydrated === false && result.reason === 'already-present')) return true;
      throw problem('TRACE_HYDRATION_FAILED');
    },
    async deliver(item) {
      const traceId = traceIdentifier(item.traceId);
      if (item.queueId !== annotationQueueId) throw problem('ANNOTATION_QUEUE_MISMATCH', { permanent: true });
      identifier(item.idempotencyKey, 'IDEMPOTENCY_KEY');
      const key = `${annotationQueueId}:${traceId}`;
      if (pending.has(key)) return pending.get(key);
      const delivery = (async () => {
        // OTLP acknowledgement can precede persistence. Outbox retries until visible.
        if (!(await traceExists(traceId))) throw problem('TRACE_NOT_VISIBLE');
        if (await findQueueItem(traceId)) return true;
        const result = await request(`/api/public/annotation-queues/${encodeURIComponent(annotationQueueId)}/items`, { method: 'POST', headers: { 'Idempotency-Key': item.idempotencyKey }, body: JSON.stringify({ objectId: traceId, objectType: 'TRACE' }) });
        if (typeof result?.id !== 'string' || result.queueId !== annotationQueueId || result.objectId !== traceId || result.objectType !== 'TRACE') throw problem('ANNOTATION_DELIVERY_UNVERIFIED');
        return true;
      })();
      pending.set(key, delivery);
      try { return await delivery; } finally { pending.delete(key); }
    },
  };
}
