import test from 'node:test';
import assert from 'node:assert/strict';
import { createLangfuseV4Transport } from '../app/flywheel/langfuse-v4.mjs';
import { OutboxWorker } from '../app/flywheel/outbox-worker.mjs';

const traceId = 'a'.repeat(32), queueId = 'local-queue';
const snapshot = { spans: [{ traceId, spanId: 'b'.repeat(16), name: 'fixture', startMs: 1, endMs: 2, attributes: {} }] };
const item = { id: 'test-item', traceId, queueId, idempotencyKey: 'test-retry-key', snapshot };
const observation = { id: 'b'.repeat(16), traceId };
const queueItem = { id: 'remote-item', queueId, objectId: traceId, objectType: 'TRACE' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function transport(fetchImpl, observability = { async hydrate(input) { const lookup = await input.lookupTrace(traceId); return lookup.exists ? { hydrated: false, reason: 'already-present' } : { hydrated: true }; } }, extra = {}) {
  return createLangfuseV4Transport({ baseUrl: 'http://127.0.0.1:3030', basicAuth: 'ZmFrZTpmYWtl', ingestUrl: 'http://collector:4318/v1/traces', ingestToken: 'fixture-only-token', annotationQueueId: queueId, fetchImpl, observability, ...extra });
}
function queuePage(data, page = 1, totalPages = Math.ceil(data.length / 100), totalItems = data.length) { return { data, meta: { page, limit: 100, totalPages, totalItems } }; }

test('v4 existence uses a filtered observations response; unsupported legacy 404 never means absent', async () => {
  const routes = [];
  const api = transport(async (url, options) => {
    routes.push(new URL(url));
    assert.equal(options.redirect, 'error'); assert.equal(options.headers.authorization, 'Basic ZmFrZTpmYWtl');
    return json({ data: routes.length === 1 ? [observation] : [], meta: {} });
  });
  assert.equal(await api.traceExists(traceId), true); assert.equal(await api.traceExists(traceId), false);
  for (const url of routes) { assert.equal(url.pathname, '/api/public/v2/observations'); assert.equal(url.searchParams.get('fields'), 'core,io'); assert.equal(JSON.parse(url.searchParams.get('filter'))[0].value, traceId); }
});

test('outbox never hydrates on 401, 503, 404, malformed JSON or unverified data', async () => {
  for (const response of [() => json({ secret: 'upstream-secret-body' }, 401), () => json({}, 503), () => json({}, 404), () => new Response('invalid json'), () => json({ data: [] , meta: { cursor: 'unexpected' } }), () => json({ data: [{ ...observation, traceId: 'c'.repeat(32) }] })]) {
    let hydrations = 0, retry;
    const api = transport(async () => response(), { async hydrate() { hydrations++; return { hydrated: true }; } });
    const store = { async claim() { return item; }, async retry(owner, claimed, details) { retry = details; return { queued: true }; }, async ack() { throw new Error('must not ack'); } };
    const result = await new OutboxWorker({ store, transport: api }).pollOwner('alice');
    assert.equal(result.delivered, false); assert.equal(hydrations, 0); assert.ok(retry.code); assert.ok(!JSON.stringify(result).includes('upstream-secret-body'));
  }
});

test('hydration rechecks v4 absence and uses distinct collector bearer authentication', async () => {
  let inputs;
  const api = transport(async () => json({ data: [], meta: {} }), { async hydrate(input) { inputs = input; assert.deepEqual(await input.lookupTrace(traceId), { api: 'observations-v2', verified: true, exists: false }); return { hydrated: true }; } });
  assert.equal(await api.hydrate(snapshot), true);
  assert.equal(inputs.ingestUrl, 'http://collector:4318/v1/traces'); assert.equal(inputs.authorization, 'Bearer fixture-only-token');
  let calls = 0;
  const failure = transport(async () => json({}, 503), { async hydrate(input) { await input.lookupTrace(traceId); calls++; return { hydrated: true }; } });
  await assert.rejects(() => failure.hydrate(snapshot), { code: 'TELEMETRY_HTTP_503' }); assert.equal(calls, 0);
});

test('delivery waits for persistence and rejects unverified upstream acknowledgements', async () => {
  let posts = 0;
  const absent = transport(async () => json({ data: [], meta: {} }));
  await assert.rejects(() => absent.deliver(item), { code: 'TRACE_NOT_VISIBLE' });
  const badAck = transport(async (url, options) => {
    if (url.includes('/observations?')) return json({ data: [observation], meta: {} });
    if (options.method === 'POST') { posts++; return json({ id: 'wrong-item', queueId, objectId: 'c'.repeat(32), objectType: 'TRACE' }); }
    return json(queuePage([]));
  });
  await assert.rejects(() => badAck.deliver(item), { code: 'ANNOTATION_DELIVERY_UNVERIFIED' }); assert.equal(posts, 1);
  await assert.rejects(() => badAck.deliver({ ...item, queueId: 'wrong-queue' }), { code: 'ANNOTATION_QUEUE_MISMATCH' });
});

test('queue pagination finds old items and bounds incomplete lookups', async () => {
  const pages = [], api = transport(async url => {
    if (url.includes('/observations?')) return json({ data: [observation], meta: {} });
    const page = Number(new URL(url).searchParams.get('page')); pages.push(page);
    return json(queuePage(page === 2 ? [queueItem] : Array.from({ length: 100 }, (_, id) => ({ ...queueItem, id: `other-${id}`, objectId: 'c'.repeat(32) })), page, 2, 101));
  });
  assert.equal(await api.deliver(item), true); assert.deepEqual(pages, [1, 2]);
  const capped = transport(async url => url.includes('/observations?') ? json({ data: [observation], meta: {} }) : json(queuePage(Array.from({ length: 100 }, (_, id) => ({ ...queueItem, id: `other-${id}`, objectId: 'c'.repeat(32) })), 1, 2, 101)), undefined, { maxQueuePages: 1 });
  await assert.rejects(() => capped.deliver(item), { code: 'ANNOTATION_LOOKUP_LIMIT' });
});

test('retry after response loss discovers persisted queue item; same-process concurrent delivery posts once', async () => {
  let stored = false, posts = 0, loseResponse = true;
  const api = transport(async (url, options) => {
    if (url.includes('/observations?')) return json({ data: [observation], meta: {} });
    if (options.method !== 'POST') return json(queuePage(stored ? [queueItem] : [], 1, stored ? 1 : 0));
    posts++; stored = true; if (loseResponse) throw new Error('unsafe vendor failure text fixture-secret');
    return json(queueItem);
  });
  await assert.rejects(() => api.deliver(item), { code: 'TELEMETRY_TRANSPORT_FAILED' });
  loseResponse = false;
  assert.equal(await api.deliver(item), true); assert.equal(posts, 1);
  stored = false; posts = 0;
  assert.deepEqual(await Promise.all([api.deliver(item), api.deliver(item)]), [true, true]); assert.equal(posts, 1);
});

test('cross-origin redirects, invalid snapshots and queue errors fail without exposing vendor payloads', async () => {
  const api = transport(async () => json({ error: 'private-upstream-content' }, 302));
  await assert.rejects(() => api.traceExists(traceId), error => error.code === 'TELEMETRY_HTTP_302' && !error.message.includes('private-upstream-content'));
  await assert.rejects(() => api.hydrate({ spans: [{ ...snapshot.spans[0], traceId: 'wrong' }] }), { code: 'INVALID_TRACE_ID' });
  await assert.rejects(() => api.hydrate({ spans: [{ ...snapshot.spans[0], attributes: { authorization: 'private-value' } }] }), { code: 'SNAPSHOT_SECRET_REJECTED' });
  const noQueue = transport(async url => url.includes('/observations?') ? json({ data: [observation], meta: {} }) : json({}, 404));
  await assert.rejects(() => noQueue.deliver(item), { code: 'TELEMETRY_HTTP_404' });
  assert.throws(() => transport(async () => json({}), undefined, { baseUrl: 'http://untrusted.example' }), { code: 'INVALID_LANGFUSE_CONFIGURATION' });
});
