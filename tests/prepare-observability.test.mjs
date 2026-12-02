import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareObservability } from '../scripts/prepare-observability.mjs';

const score = { id: 'fixture-score', name: 'Task verdict', dataType: 'BOOLEAN', isArchived: false, categories: [{ label: 'False', value: 0 }, { label: 'True', value: 1 }] };
const queue = { id: 'fixture-queue', name: 'Eval Trace local regression', scoreConfigIds: [score.id] };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const page = data => ({ data, meta: { page: 1, limit: 100, totalItems: data.length, totalPages: data.length ? 1 : 0 } });
async function file(t, extra = '') {
  const dir = await mkdtemp(path.join(tmpdir(), 'eval-trace-observability-setup-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, '.env');
  await writeFile(filename, `# Fixture only\nLANGFUSE_OTEL_BASIC_AUTH=ZmFrZTpmYWtl\nUNRELATED='keep these exact bytes'\n${extra}`, { mode: 0o666 });
  return filename;
}

test('first preparation creates once, rerun reuses IDs and preserves protected environment bytes', async t => {
  const envPath = await file(t); let configs = [], queues = [], posts = 0;
  const fetchImpl = async (url, options) => {
    assert.equal(options.redirect, 'error'); assert.equal(options.headers.authorization, 'Basic ZmFrZTpmYWtl');
    if (new URL(url).pathname.endsWith('/score-configs')) {
      if (options.method === 'POST') { posts++; configs = [score]; return json(score); }
      return json(page(configs));
    }
    if (options.method === 'POST') { posts++; queues = [queue]; return json(queue); }
    return json(page(queues));
  };
  const first = await prepareObservability({ envPath, fetchImpl });
  assert.equal(first.createdScore, true); assert.equal(first.createdQueue, true); assert.equal(posts, 2);
  const content = await readFile(envPath, 'utf8');
  assert.ok(content.includes("UNRELATED='keep these exact bytes'")); assert.match(content, /LANGFUSE_ANNOTATION_QUEUE_ID=fixture-queue/);
  assert.equal((await stat(envPath)).mode & 0o777, 0o600);
  const second = await prepareObservability({ envPath, fetchImpl });
  assert.equal(second.createdScore, false); assert.equal(second.createdQueue, false); assert.equal(posts, 2);
  assert.equal(await readFile(envPath, 'utf8'), content);
});

test('configured missing or incompatible resources fail before replacement queues are created', async t => {
  const missing = await file(t, 'LANGFUSE_ANNOTATION_QUEUE_ID=removed-queue\n'); let posts = 0;
  const fetchImpl = async (url, options) => { if (options.method === 'POST') posts++; return json(page(new URL(url).pathname.endsWith('/score-configs') ? [score] : [queue])); };
  await assert.rejects(() => prepareObservability({ envPath: missing, fetchImpl }), { code: 'OBSERVABILITY_CONFIGURED_QUEUE_MISSING' });
  assert.equal(posts, 0);
  const incompatible = await file(t);
  await assert.rejects(() => prepareObservability({ envPath: incompatible, fetchImpl: async (url, options) => { if (options.method === 'POST') posts++; return json(page(new URL(url).pathname.endsWith('/score-configs') ? [{ ...score, isArchived: true }] : [queue])); } }), { code: 'OBSERVABILITY_SCORE_INCOMPATIBLE' });
  assert.equal(posts, 0);
});

test('ambiguous names and incomplete pagination never authorize creating another resource', async t => {
  const envPath = await file(t); let posts = 0;
  await assert.rejects(() => prepareObservability({ envPath, fetchImpl: async (url, options) => { if (options.method === 'POST') posts++; return json(page(new URL(url).pathname.endsWith('/score-configs') ? [score, { ...score, id: 'duplicate-score' }] : [])); } }), { code: 'OBSERVABILITY_SCORE_AMBIGUOUS' });
  await assert.rejects(() => prepareObservability({ envPath, fetchImpl: async () => json({ data: [], meta: { page: 1, limit: 100, totalItems: 101, totalPages: 2 } }) }), { code: 'OBSERVABILITY_SETUP_PAGINATION_UNVERIFIED' });
  assert.equal(posts, 0);
});

test('auth failures are sanitized and the local lock prevents simultaneous setup calls', async t => {
  const envPath = await file(t);
  await assert.rejects(() => prepareObservability({ envPath, fetchImpl: async () => json({ message: 'ZmFrZTpmYWtl unsafe vendor body' }, 401) }), error => error.code === 'OBSERVABILITY_SETUP_HTTP_401' && !error.message.includes('ZmFrZTpmYWtl'));
  let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  const first = prepareObservability({ envPath, fetchImpl: async url => { entered(); await paused; return json(page(new URL(url).pathname.endsWith('/score-configs') ? [score] : [queue])); } });
  await ready;
  await assert.rejects(() => prepareObservability({ envPath, fetchImpl: async () => json({}) }), { code: 'OBSERVABILITY_SETUP_ALREADY_RUNNING' });
  release(); await first;
});
