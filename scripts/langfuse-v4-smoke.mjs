import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createLangfuseV4Transport } from '../app/flywheel/langfuse-v4.mjs';
import { createObservability } from '../app/observability/bridge.mjs';

const values = Object.fromEntries((await readFile('.env', 'utf8')).split('\n').filter(line => line.startsWith('LANGFUSE_') || line.startsWith('OTEL_INGEST_TOKEN=') || line.startsWith('OTEL_TRACES_URL=')).map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
const base = values.LANGFUSE_BASE_URL || `http://127.0.0.1:${values.LANGFUSE_PORT || 3030}`;
const ingestUrl = values.OTEL_TRACES_URL;
assert.ok(ingestUrl && values.OTEL_INGEST_TOKEN && values.LANGFUSE_OTEL_BASIC_AUTH, 'Configure external Langfuse and OTLP endpoints in .env');
const headers = { authorization: `Basic ${values.LANGFUSE_OTEL_BASIC_AUTH}`, 'content-type': 'application/json' };
async function publicApi(route, options = {}) {
  const response = await fetch(base + route, { ...options, headers, signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!response.ok) throw new Error(`LANGFUSE_SMOKE_HTTP_${response.status}`);
  return response.json();
}
const configs = await publicApi('/api/public/score-configs');
let score = configs.data.find(row => row.name === 'Task verdict' && row.dataType === 'BOOLEAN' && !row.isArchived);
let createdScore = false, createdQueue = false;
if (!score) { score = await publicApi('/api/public/score-configs', { method: 'POST', body: JSON.stringify({ name: 'Task verdict', dataType: 'BOOLEAN', description: 'Binary human verdict: 0 Fail, 1 Pass.' }) }); createdScore = true; }
const queues = await publicApi('/api/public/annotation-queues');
let queue = queues.data.find(row => row.name === 'Eval Trace local regression' && row.scoreConfigIds.includes(score.id));
if (!queue) { queue = await publicApi('/api/public/annotation-queues', { method: 'POST', body: JSON.stringify({ name: 'Eval Trace local regression', description: 'Local integration review queue; synthetic acceptance items are labeled.', scoreConfigIds: [score.id] }) }); createdQueue = true; }

const observability = createObservability({ secrets: [values.OTEL_INGEST_TOKEN, values.LANGFUSE_OTEL_BASIC_AUTH] });
const transport = createLangfuseV4Transport({ baseUrl: base, basicAuth: values.LANGFUSE_OTEL_BASIC_AUTH, observability, ingestUrl, ingestToken: values.OTEL_INGEST_TOKEN, annotationQueueId: queue.id });
const resuming = process.argv.includes('--resume');
const checkpoint = resuming ? JSON.parse(await readFile('artifacts/langfuse-v4-pending.json', 'utf8')) : null;
const traceId = checkpoint?.traceId || randomBytes(16).toString('hex'), spanId = checkpoint?.spanId || randomBytes(8).toString('hex');
if (resuming) assert.ok(checkpoint.queueId === queue.id && checkpoint.initialAbsenceVerified === true && checkpoint.hydrationAcknowledged === true && /^[a-f0-9]{32}$/.test(traceId) && /^[a-f0-9]{16}$/.test(spanId), 'Resume requires a sanitized checkpoint from an acknowledged synthetic hydration');
const start = Date.now();
const snapshot = { spans: [{ traceId, spanId, name: 'synthetic-v4-outbox-acceptance', startMs: start, endMs: start + 10, status: 'ERROR', statusMessage: 'Synthetic badcase for transport verification', attributes: { 'langfuse.observation.type': 'agent', 'langfuse.trace.name': 'synthetic-v4-outbox-acceptance', 'langfuse.session.id': 'synthetic-v4-outbox-acceptance', 'langfuse.observation.input': 'Synthetic fixture only. No model or user data.', 'langfuse.observation.output': 'Synthetic failure retained for annotation delivery acceptance.' } }] };
if (!resuming) {
  assert.equal(await transport.traceExists(traceId), false);
  assert.equal(await transport.hydrate(snapshot), true);
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/langfuse-v4-pending.json', JSON.stringify({ source: 'configured-otlp-with-synthetic-span', traceId, spanId, queueId: queue.id, initialAbsenceVerified: true, hydrationAcknowledged: true }, null, 2));
}
console.log(`LANGFUSE V4: waiting for actual observation ${traceId}${resuming ? ' (resumed checkpoint)' : ''}`);
const deadline = performance.now() + 180000;
let visible = false;
while (performance.now() < deadline && !visible) {
  try { visible = await transport.traceExists(traceId); }
  catch (error) { if (error.permanent || !['TELEMETRY_TRANSPORT_FAILED', 'TELEMETRY_HTTP_503', 'TELEMETRY_HTTP_429'].includes(error.code)) throw error; }
  if (!visible) await new Promise(resolve => setTimeout(resolve, 750));
}
if (!visible) {
  await writeFile('artifacts/langfuse-v4-smoke.json', JSON.stringify({ source: 'configured-otlp-and-langfuse-v4-with-synthetic-span', status: 'failed', traceId, spanId, queueId: queue.id, reasonCode: 'HYDRATED_OBSERVATION_NOT_VISIBLE_BEFORE_DEADLINE', hydrationAcknowledged: true, hydratedSpanActuallyVisible: false, resumable: true }, null, 2));
  assert.fail('Hydrated span must actually persist in Langfuse v4; sanitized checkpoint permits --resume');
}
const item = { traceId, queueId: queue.id, idempotencyKey: `synthetic-${traceId}` };
assert.equal(await transport.deliver(item), true);
assert.equal(await transport.deliver(item), true);
const delivered = await publicApi(`/api/public/annotation-queues/${queue.id}/items?limit=100`);
const matching = delivered.data.filter(row => row.objectId === traceId && row.objectType === 'TRACE');
assert.equal(matching.length, 1, 'Response-loss retry lookup must avoid duplicate upstream queue items');
const legacy = await fetch(`${base}/api/public/traces/${traceId}`, { headers, signal: AbortSignal.timeout(5000) });
const unsupported = createLangfuseV4Transport({ baseUrl: base, basicAuth: Buffer.from('invalid:invalid').toString('base64'), observability, ingestUrl: ingestUrl, ingestToken: values.OTEL_INGEST_TOKEN, annotationQueueId: queue.id });
await assert.rejects(() => unsupported.traceExists(traceId), { code: 'TELEMETRY_HTTP_401' });
await publicApi(`/api/public/annotation-queues/${queue.id}/items/${matching[0].id}`, { method: 'DELETE' });
await observability.close();
await mkdir('artifacts', { recursive: true });
await writeFile('artifacts/langfuse-queue-id.json', JSON.stringify({ source: 'configured-langfuse-v4', id: queue.id, scoreConfigId: score.id, name: queue.name }, null, 2));
await writeFile('artifacts/langfuse-v4-smoke.json', JSON.stringify({ source: 'configured-otlp-and-langfuse-v4-with-synthetic-span', status: 'passed', traceId, spanId, queueId: queue.id, scoreConfigId: score.id, createdScore, createdQueue, resumedCheckpoint: resuming, scoreAndQueueVerified: true, filteredEmptyLookupVerified: true, hydratedSpanActuallyVisible: true, deliveryCountAfterRetry: matching.length, authenticationFailureRejected: true, legacyTraceHttpStatus: legacy.status, legacyRouteUsedForAbsence: false, syntheticQueueItemRemoved: true, crossProcessExactlyOnce: false }, null, 2));
await rm('artifacts/langfuse-v4-pending.json', { force: true });
console.log(`LANGFUSE V4 PASS: actual filtered lookup, OTLP hydration, visible observation, one queue item after retry; ${traceId}`);
