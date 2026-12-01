import { fail, identifier, number, snapshotJson } from '../data/contracts.mjs';

export function createLangfuseTransport({ baseUrl, basicAuth, hydrate, fetchImpl = globalThis.fetch, timeoutMs = 5000 }) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !basicAuth || typeof hydrate !== 'function') fail('INVALID_LANGFUSE_CONFIGURATION', 400);
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) fail('LANGFUSE_HTTPS_REQUIRED', 400);
  number(timeoutMs, { min: 100, max: 30000, integer: true });
  const request = (route, options = {}) => fetchImpl(`${baseUrl.replace(/\/$/, '')}${route}`, { ...options, headers: { authorization: `Basic ${basicAuth}`, 'content-type': 'application/json', ...options.headers }, signal: AbortSignal.timeout(timeoutMs) });
  return {
    async traceExists(traceId) { const response = await request(`/api/public/traces/${encodeURIComponent(traceId)}`); if (response.ok) return true; if (response.status === 404) return false; throw httpError(response.status); },
    async hydrate(snapshot) { snapshotJson(snapshot); return hydrate(snapshot); },
    async deliver(item) { const response = await request(`/api/public/annotation-queues/${encodeURIComponent(item.queueId)}/items`, { method: 'POST', headers: { 'Idempotency-Key': item.idempotencyKey }, body: JSON.stringify({ objectId: item.traceId, objectType: 'TRACE' }) }); if (!response.ok && response.status !== 409) throw httpError(response.status); return true; },
  };
}
function httpError(status) { return Object.assign(new Error(`TELEMETRY_HTTP_${status}`), { code: `TELEMETRY_HTTP_${status}`, permanent: status >= 400 && status < 500 && ![408, 429].includes(status) }); }
export class OutboxWorker {
  constructor({ store, transport, now = Date.now, leaseMs = 30000 }) { Object.assign(this, { store, transport, now, leaseMs }); }
  async pollOwner(ownerId) {
    identifier(ownerId, 'OWNER');
    const item = await this.store.claim(ownerId, { now: this.now(), leaseMs: this.leaseMs });
    if (!item) return { claimed: false };
    let hydrated = false;
    try {
      if (!(await this.transport.traceExists(item.traceId))) {
        snapshotJson(item.snapshot);
        if (!(await this.transport.hydrate(item.snapshot))) fail('TRACE_HYDRATION_FAILED', 503);
        hydrated = true;
      }
      if (!(await this.transport.deliver(item))) fail('ANNOTATION_DELIVERY_FAILED', 503);
      await this.store.ack(ownerId, item, { hydrated, now: this.now() });
      return { claimed: true, delivered: true, hydrated, id: item.id };
    } catch (error) {
      const result = await this.store.retry(ownerId, item, { code: error.code || 'DELIVERY_FAILED', permanent: !!error.permanent, hydrated, now: this.now() }).catch((retryError) => { if (retryError.code !== 'OUTBOX_LEASE_LOST') throw retryError; return { leaseLost: true }; });
      return { claimed: true, delivered: false, hydrated, code: error.code || 'DELIVERY_FAILED', ...result };
    }
  }
}
