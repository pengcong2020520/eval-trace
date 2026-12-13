import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { createApplication } from '../app/server/application.mjs';
import { ensureComparisonSchema } from '../app/server/comparisons.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { MAX_COVER_BYTES, STAGING_TTL_MS, validateRealVideoRun } from '../app/server/real-video-runs.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const schema = JSON.parse(await readFile(new URL('../docs/reference/real-video-run-v1.schema.json', import.meta.url), 'utf8'));
const validateSchema = new Ajv2020({ strict: true }).compile(schema);
function manifest(mp4, cover, runId = 'synthetic-video-1') {
  return {
    schemaVersion: 'real-video-run/v1', runId, caseId: 'sample-clip', provenance: 'protocol-fixture',
    agent: { id: 'test-agent', version: 'v1' }, pack: { id: 'test-pack', version: 'v1' },
    models: [{ role: 'editor', id: 'example/model', revision: 'v1' }],
    sources: [{ sha256: 'a'.repeat(64), rightsDecision: 'approved', privacyDecision: 'not-required' }],
    variants: [{
      variantId: 'cut-a', edlSummary: { durationSec: 0.6, clipCount: 1, summary: 'Synthetic testsrc clip.' },
      artifacts: {
        mp4: { id: 'artifacts/cut-a.mp4', sha256: sha(mp4), bytes: mp4.length, mime: 'video/mp4', durationSec: 0.6, width: 64, height: 96 },
        cover: { id: 'artifacts/cut-a.png', sha256: sha(cover), bytes: cover.length, mime: 'image/png', width: 64, height: 96 },
      },
      qc: [{ id: 'duration', rawValue: 0.6, unit: 'seconds', verdict: 'PASS' }],
      cost: { amount: null, currency: null, cost_source: 'unknown' },
    }],
  };
}
function fixtureBuffers() {
  // Validation-only bytes; the API tests below use ffmpeg's generated testsrc instead.
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(20)]);
  const cover = Buffer.from('89504e470d0a1a0a00000000', 'hex');
  return { mp4, cover };
}
function clone(value) { return structuredClone(value); }
function rejects(value) { assert.throws(() => validateRealVideoRun(value), { code: 'INVALID_VIDEO_MANIFEST' }); }
function assertKeys(value, keys) { assert.deepEqual(Object.keys(value).sort(), [...keys].sort()); }
async function exists(file) { try { await stat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }

test('existing E2 score tables gain the blind review binding without losing scores', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY);
      CREATE TABLE comparison_video_scores (
        run_id TEXT, case_id TEXT, variant_id TEXT, artifact_sha256 TEXT, reviewer_id TEXT,
        score INTEGER, comment TEXT, blind INTEGER, created_ms INTEGER, updated_ms INTEGER,
        PRIMARY KEY(run_id,case_id,variant_id,artifact_sha256,reviewer_id));`);
    db.prepare('INSERT INTO comparison_video_scores VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run('old-run', 'old-case', 'cut-a', 'a'.repeat(64), 'reviewer', 4, 'Earlier score', 0, 1, 2);
    ensureComparisonSchema(db);
    ensureComparisonSchema(db);
    assert.ok(db.prepare('PRAGMA table_info(comparison_video_scores)').all().some((column) => column.name === 'blind_review_id'));
    assert.equal(db.prepare('SELECT comment FROM comparison_video_scores').get().comment, 'Earlier score');
  } finally { db.close(); }
});

test('real-video-run/v1 accepts a complete manifest and rejects unsafe refs, missing evidence, and unknown cost as zero', () => {
  const { mp4, cover } = fixtureBuffers();
  const good = manifest(mp4, cover);
  assert.equal(validateSchema(good), true, JSON.stringify(validateSchema.errors));
  assert.equal(validateRealVideoRun(good), good);
  assert.equal(validateRealVideoRun({ ...good, provenance: 'live-run' }).provenance, 'live-run');
  for (const badId of ['/Users/example/movie.mp4', 'https://example.test/movie.mp4', 'artifacts/../movie.mp4', 'artifacts/sub/movie.mp4']) {
    const bad = clone(good); bad.variants[0].artifacts.mp4.id = badId; rejects(bad);
    assert.equal(validateSchema(bad), false);
  }
  const secretSummary = clone(good); secretSummary.variants[0].edlSummary.summary = 'Source /Users/example/private.mp4'; rejects(secretSummary);
  const sourcePath = clone(good); sourcePath.sources[0].path = '/private/video.mp4'; rejects(sourcePath);
  const duplicateVariant = clone(good); duplicateVariant.variants.push(clone(good.variants[0])); rejects(duplicateVariant);
  const unknownAsZero = clone(good); unknownAsZero.variants[0].cost.amount = 0; rejects(unknownAsZero);
  assert.equal(validateSchema(unknownAsZero), false);
  const missingQcRaw = clone(good); delete missingQcRaw.variants[0].qc[0].rawValue; rejects(missingQcRaw);
  assert.equal(validateSchema(missingQcRaw), false);
  const nullPass = clone(good); nullPass.variants[0].qc[0].rawValue = null; rejects(nullPass);
  assert.equal(validateSchema(nullPass), false);
  const nullBlock = clone(nullPass); nullBlock.variants[0].qc[0].verdict = 'BLOCK';
  assert.equal(validateSchema(nullBlock), true, JSON.stringify(validateSchema.errors));
  assert.equal(validateRealVideoRun(nullBlock), nullBlock);
  const longAllowedId = clone(good); longAllowedId.variants[0].artifacts.cover.id = `artifacts/${'a'.repeat(128)}.jpeg`;
  longAllowedId.variants[0].artifacts.cover.mime = 'image/jpeg';
  assert.equal(validateSchema(longAllowedId), true, JSON.stringify(validateSchema.errors));
  assert.equal(validateRealVideoRun(longAllowedId), longAllowedId);
  const longRejectedId = clone(longAllowedId); longRejectedId.variants[0].artifacts.cover.id = `artifacts/${'a'.repeat(129)}.jpeg`;
  rejects(longRejectedId); assert.equal(validateSchema(longRejectedId), false);
  const ordinaryChinese = clone(good);
  ordinaryChinese.variants[0].edlSummary.summary = '开头：00:03-00:08，镜头占比 65%，保留原声（不加配乐）。';
  assert.equal(validateRealVideoRun(ordinaryChinese), ordinaryChinese);
  const relativeArtifact = clone(good);
  relativeArtifact.variants[0].edlSummary.summary = '开头/结尾，1/3 镜头用 A/B 对照；产物 artifacts/cut-a.mp4。';
  assert.equal(validateRealVideoRun(relativeArtifact), relativeArtifact);
  for (const unsafe of ['镜头：/Users/example/private.mp4', '镜头（/home/runner/clip.mp4）',
    '素材在/Users/someone/x.mp4', '“/Users/someone/x.mp4”', "'/home/a/b'", '"C:\\Users\\a\\b"',
    '素材在/data/private.mp4', '“/workspace/run/clip.mp4”', "'/mnt-like/raw/clip.mov'",
    '素材在~/cache/raw.mp4', '“~/exports/run/clip.mp4”', '"/source.mov"',
    '来源 //server/share/clip.mp4', '来源 \\\\server\\share\\clip.mp4',
    '口播 password=sample-value', '说明 token: abc123', '来源 C:/Users/example/clip.mp4', '来源 C:\\Users\\example\\clip.mp4']) {
    const bad = clone(good); bad.variants[0].edlSummary.summary = unsafe; rejects(bad);
  }
  const hugeCover = clone(good); hugeCover.variants[0].artifacts.cover.bytes = MAX_COVER_BYTES + 1; rejects(hugeCover);
});

async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-video-run-'));
  const videoPath = path.join(dir, 'testsrc.mp4'), coverPath = path.join(dir, 'cover.png');
  const ffmpeg = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x96:rate=5',
    '-frames:v', '3', '-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', videoPath], { encoding: 'utf8' });
  assert.equal(ffmpeg.status, 0, ffmpeg.stderr || ffmpeg.error?.message);
  const cover = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', videoPath, '-frames:v', '1', '-y', coverPath], { encoding: 'utf8' });
  assert.equal(cover.status, 0, cover.stderr || cover.error?.message);
  const generatedMp4 = await readFile(videoPath), png = await readFile(coverPath);
  // A valid trailing MP4 free box crosses several 64 KiB hash/copy chunks.
  const freeBox = Buffer.alloc(128 * 1024 + 8);
  freeBox.writeUInt32BE(freeBox.length, 0); freeBox.write('free', 4, 'ascii');
  const mp4 = Buffer.concat([generatedMp4, freeBox]);
  const app = createApplication({ dataDir: dir, provider: createReplayProvider(), evaluationJobs: null });
  await app.listen(0);
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const login = async (username) => {
    const response = await fetch(`${app.baseUrl}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: 'local-demo' }) });
    assert.equal(response.status, 200);
    return (await response.json()).token;
  };
  return { app, dir, mp4, png, admin: await login('admin'), alice: await login('alice') };
}
const headers = (token, extras = {}) => ({ authorization: `Bearer ${token}`, ...extras });
async function upload(baseUrl, token, bytes, mime) {
  return fetch(`${baseUrl}/admin/evals/video-media/staging/${sha(bytes)}`, {
    method: 'PUT', headers: headers(token, { 'content-type': mime }), body: bytes,
  });
}
async function importRun(baseUrl, token, body, route = '/admin/evals/runs/import') {
  return fetch(`${baseUrl}${route}`, {
    method: 'POST', headers: headers(token, { 'content-type': 'application/json' }), body: JSON.stringify(body),
  });
}

test('admin import copies ffmpeg testsrc media, preserves video variants in comparison storage, and serves verified ranges', async (t) => {
  const { app, dir, mp4, png, admin, alice } = await setup(t);
  const body = manifest(mp4, png);
  for (const [bytes, mime] of [[mp4, 'video/mp4'], [png, 'image/png']]) {
    const response = await upload(app.baseUrl, admin, bytes, mime);
    assert.equal(response.status, 201, await response.text());
  }
  const imported = await importRun(app.baseUrl, admin, body);
  const importedText = await imported.text();
  assert.equal(imported.status, 201, importedText);
  assert.equal(JSON.parse(importedText).provenance, 'protocol-fixture');
  assert.equal(await exists(path.join(dir, 'real-video-media', 'staging', sha(mp4))), false);
  assert.equal(await exists(path.join(dir, 'real-video-media', 'staging', sha(png))), false);
  const mediaUrl = `${app.baseUrl}/admin/evals/video-media/${sha(mp4)}`;
  assert.equal((await fetch(mediaUrl)).status, 401);
  assert.equal((await fetch(mediaUrl, { headers: headers(alice) })).status, 403);
  const full = await fetch(mediaUrl, { headers: headers(admin) });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), mp4);
  const coverRead = await fetch(`${app.baseUrl}/admin/evals/video-media/${sha(png)}`, { headers: headers(admin) });
  assert.equal(coverRead.status, 200);
  assert.equal(coverRead.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await coverRead.arrayBuffer()), png);
  const partial = await fetch(mediaUrl, { headers: headers(admin, { range: 'bytes=4-11' }) });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 4-11/${mp4.length}`);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), mp4.subarray(4, 12));
  const suffix = await fetch(mediaUrl, { headers: headers(admin, { range: 'bytes=-5' }) });
  assert.equal(suffix.status, 206);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), mp4.subarray(-5));
  const openEnded = await fetch(mediaUrl, { headers: headers(admin, { range: 'bytes=8-' }) });
  assert.equal(openEnded.status, 206);
  assert.deepEqual(Buffer.from(await openEnded.arrayBuffer()), mp4.subarray(8));
  const invalidRange = await fetch(mediaUrl, { headers: headers(admin, { range: 'bytes=999999-' }) });
  assert.equal(invalidRange.status, 416);
  assert.equal((await fetch(mediaUrl, { headers: headers(admin, { range: 'bytes=0-1,4-5' }) })).status, 416);
  const head = await fetch(mediaUrl, { method: 'HEAD', headers: headers(admin) });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get('content-length')), mp4.length);
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  const next = manifest(mp4, png, 'synthetic-video-2');
  next.variants[0].edlSummary.summary = 'A second synthetic description.';
  const second = await importRun(app.baseUrl, admin, next, '/admin/evals/video-runs/import');
  assert.equal(second.status, 201, await second.text());
  const comparison = await fetch(`${app.baseUrl}/admin/evals/compare/case?baselineRunId=${body.runId}&candidateRunId=${next.runId}&caseId=${body.caseId}`, { headers: headers(admin) });
  assert.equal(comparison.status, 200);
  const detail = await comparison.json();
  assert.equal(detail.before.video.variants[0].artifacts.mp4.sha256, sha(mp4));
  assert.equal(detail.after.video.variants[0].edlSummary.summary, 'A second synthetic description.');
  assert.equal(detail.before.video.provenance, 'protocol-fixture');
  const runs = await fetch(`${app.baseUrl}/admin/evals/runs`, { headers: headers(admin) });
  assert.equal((await runs.json()).runs.filter((run) => run.id.startsWith('synthetic-video-')).length, 2);

  await writeFile(path.join(dir, 'real-video-media', 'objects', sha(mp4)), Buffer.alloc(mp4.length));
  assert.equal((await fetch(mediaUrl, { headers: headers(admin) })).status, 409);
  assert.equal((await fetch(mediaUrl, { method: 'HEAD', headers: headers(admin) })).status, 409);
});

test('short-lived media grants stream verified ranges and end with the issuing admin session', async (t) => {
  const { app, mp4, png, admin, alice } = await setup(t);
  for (const [bytes, mime] of [[mp4, 'video/mp4'], [png, 'image/png']]) {
    assert.equal((await upload(app.baseUrl, admin, bytes, mime)).status, 201);
  }
  assert.equal((await importRun(app.baseUrl, admin, manifest(mp4, png))).status, 201);
  const grantPath = '/admin/evals/video-media/grants';
  const grantRequest = (token, sha256) => fetch(`${app.baseUrl}${grantPath}`, {
    method: 'POST', headers: headers(token, { 'content-type': 'application/json' }), body: JSON.stringify({ sha256 }),
  });
  assert.equal((await grantRequest(alice, sha(mp4))).status, 403);
  assert.equal((await grantRequest(admin, 'f'.repeat(64))).status, 404);
  const issued = await grantRequest(admin, sha(mp4));
  assert.equal(issued.status, 201);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  const grant = await issued.json();
  assert.match(grant.url, /^\/admin\/evals\/video-play\/[A-Za-z0-9_-]{43}$/);
  assert.ok(grant.expiresAt > Date.now());
  const partial = await fetch(`${app.baseUrl}${grant.url}`, { headers: { range: 'bytes=8-23', 'sec-fetch-site': 'same-origin' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('cache-control'), 'no-store');
  assert.equal(partial.headers.get('referrer-policy'), 'no-referrer');
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), mp4.subarray(8, 24));
  assert.equal((await fetch(`${app.baseUrl}${grant.url}`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(`${app.baseUrl}${grant.url}`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${app.baseUrl}/admin/evals/video-play/${'x'.repeat(43)}`)).status, 404);
  assert.equal((await fetch(`${app.baseUrl}/auth/logout`, { method: 'POST', headers: headers(admin, { 'content-type': 'application/json' }), body: '{}' })).status, 200);
  assert.equal((await fetch(`${app.baseUrl}${grant.url}`)).status, 401);
});

test('MP4 scores persist by exact SHA and reviewer, validate input, and keep comments as text', async (t) => {
  const { app, dir, mp4, png, admin, alice } = await setup(t);
  for (const [bytes, mime] of [[mp4, 'video/mp4'], [png, 'image/png']]) {
    assert.equal((await upload(app.baseUrl, admin, bytes, mime)).status, 201);
  }
  const first = manifest(mp4, png);
  const second = manifest(mp4, png, 'synthetic-video-2');
  assert.equal((await importRun(app.baseUrl, admin, first)).status, 201);
  assert.equal((await importRun(app.baseUrl, admin, second)).status, 201);
  const scoreUrl = `${app.baseUrl}/admin/evals/compare/video-score`;
  const detailUrl = `${app.baseUrl}/admin/evals/compare/case?baselineRunId=${first.runId}&candidateRunId=${second.runId}&caseId=${first.caseId}`;
  const input = { runId: first.runId, caseId: first.caseId, variantId: 'cut-a', artifactSha256: sha(mp4),
    score: 4, comment: '<img src=x onerror="window.scoreXss=true"> good cut' };
  const score = (token, body) => fetch(scoreUrl, { method: 'POST', headers: headers(token, { 'content-type': 'application/json' }), body: JSON.stringify(body) });
  assert.equal((await score(alice, input)).status, 403);
  for (const badScore of [0, 6, 2.5, '5', null]) assert.equal((await score(admin, { ...input, score: badScore })).status, 400);
  assert.equal((await score(admin, { ...input, comment: 'x'.repeat(2001) })).status, 400);
  assert.equal((await score(admin, { ...input, comment: '' })).status, 400);
  assert.equal((await score(admin, { ...input, artifactSha256: 'f'.repeat(64) })).status, 409);
  assert.equal((await score(admin, { ...input, blind: 'true' })).status, 400);
  assert.equal((await score(admin, { ...input, blind: true })).status, 400);
  const saved = await score(admin, input);
  const savedText = await saved.text();
  assert.equal(saved.status, 200, savedText);
  const original = JSON.parse(savedText).score;
  assert.equal(original.score, 4);
  assert.equal(original.blind, false);
  assert.equal(original.comment, input.comment);
  assert.ok(original.createdAt <= original.updatedAt);
  assert.equal((await score(admin, { ...input, score: 5, comment: 'Better cut' })).status, 200);
  const detail = await (await fetch(detailUrl, { headers: headers(admin) })).json();
  assert.equal(detail.videoScores.length, 1);
  assert.equal(detail.videoScores[0].score, 5);
  assert.equal(detail.videoScores[0].createdAt, original.createdAt);
  assert.equal(detail.videoSummary.before.meanScore, 5);
  assert.equal(detail.videoSummary.before.scoredCount, 1);
  assert.equal(detail.videoSummary.after.scoredCount, 0);

  const db = new DatabaseSync(path.join(dir, 'eval-trace.sqlite'));
  try {
    db.prepare("UPDATE users SET role='admin' WHERE username='alice'").run();
  } finally { db.close(); }
  const aliceDetail = await (await fetch(detailUrl, { headers: headers(alice) })).json();
  assert.deepEqual(aliceDetail.videoScores, []);
  assert.equal(aliceDetail.videoSummary.before.scoredCount, 0);
  assert.equal((await score(alice, { ...input, score: 2, comment: 'Different reviewer' })).status, 200);
  const adminAgain = await (await fetch(detailUrl, { headers: headers(admin) })).json();
  assert.equal(adminAgain.videoScores[0].score, 5);
  const aliceAgain = await (await fetch(detailUrl, { headers: headers(alice) })).json();
  assert.equal(aliceAgain.videoScores[0].score, 2);

  const changedSha = 'e'.repeat(64);
  const db2 = new DatabaseSync(path.join(dir, 'eval-trace.sqlite'));
  try {
    const row = db2.prepare('SELECT cases_json FROM eval_run_records WHERE id=?').get(first.runId);
    const cases = JSON.parse(row.cases_json);
    cases[0].video.variants[0].artifacts.mp4.sha256 = changedSha;
    db2.prepare('UPDATE eval_run_records SET cases_json=? WHERE id=?').run(JSON.stringify(cases), first.runId);
  } finally { db2.close(); }
  const rerendered = await (await fetch(detailUrl, { headers: headers(admin) })).json();
  assert.equal(rerendered.videoSummary.before.scoredCount, 0);
  assert.deepEqual(rerendered.videoScores, []);
  assert.equal((await score(admin, input)).status, 409);
  assert.equal((await score(admin, { ...input, artifactSha256: changedSha })).status, 200);

  await app.close();
  const reopened = createApplication({ dataDir: dir, provider: createReplayProvider(), evaluationJobs: null });
  try {
    await reopened.listen(0);
    const persisted = await (await fetch(`${reopened.baseUrl}${new URL(detailUrl).pathname}${new URL(detailUrl).search}`, { headers: headers(admin) })).json();
    assert.equal(persisted.videoScores[0].artifactSha256, changedSha);
    assert.equal(persisted.videoScores[0].comment, input.comment);
    assert.equal(persisted.videoSummary.before.scoredCount, 1);
  } finally { await reopened.close(); }
});

test('blind A/B assignment and score receipts stay server-owned until every MP4 is scored', async (t) => {
  const { app, mp4, png, admin, alice } = await setup(t);
  for (const [bytes, mime] of [[mp4, 'video/mp4'], [png, 'image/png']]) {
    assert.equal((await upload(app.baseUrl, admin, bytes, mime)).status, 201);
  }
  const baseline = manifest(mp4, png, 'blind-baseline');
  const candidate = manifest(mp4, png, 'blind-candidate');
  const hiddenMarker = `hidden-${randomUUID()}`;
  candidate.variants[0].edlSummary.summary = hiddenMarker;
  candidate.variants[0].qc.push({ id: 'run-note', rawValue: 'blind-candidate', unit: 'candidate', verdict: 'PASS' });
  assert.equal((await importRun(app.baseUrl, admin, baseline)).status, 201);
  assert.equal((await importRun(app.baseUrl, admin, candidate)).status, 201);
  const jsonPost = (route, body, token = admin) => fetch(`${app.baseUrl}${route}`, {
    method: 'POST', headers: headers(token, { 'content-type': 'application/json' }), body: JSON.stringify(body),
  });
  assert.equal((await jsonPost('/admin/evals/compare/video-score', { runId: baseline.runId,
    caseId: baseline.caseId, variantId: 'cut-a', artifactSha256: sha(mp4), score: 5,
    comment: 'Prior labelled score' })).status, 200);
  const startInput = { baselineRunId: baseline.runId, candidateRunId: candidate.runId, caseId: baseline.caseId };
  const started = await jsonPost('/admin/evals/compare/blind/start', startInput);
  assert.equal(started.status, 201);
  const { reviewId } = await started.json();
  assert.equal((await (await jsonPost('/admin/evals/compare/blind/start', startInput)).json()).reviewId, reviewId);
  assert.equal((await jsonPost('/admin/evals/compare/blind/start', { ...startInput, caseId: 'other-case' })).status, 423);
  const readUrl = `${app.baseUrl}/admin/evals/compare/blind/${reviewId}`;
  const first = await fetch(readUrl, { headers: headers(admin) });
  assert.equal(first.status, 200);
  const payload = await first.json();
  assertKeys(payload, ['reviewId', 'scoredCount', 'totalCount', 'complete', 'sides']);
  for (const side of payload.sides) {
    assertKeys(side, ['side', 'variants']);
    for (const variant of side.variants) {
      assertKeys(variant, ['variantId', 'mp4', 'cover', 'edlSummary', 'qc', 'score']);
      assertKeys(variant.mp4, ['url', 'expiresAt', 'durationSec']);
      assertKeys(variant.cover, ['url', 'expiresAt']);
      assertKeys(variant.edlSummary, ['durationSec', 'clipCount']);
      for (const check of variant.qc) {
        assert.ok(Object.keys(check).every((key) => ['id', 'rawValue', 'unit'].includes(key)));
        assert.match(check.id, /^QC \d+$/);
        assert.notEqual(typeof check.rawValue, 'string');
      }
    }
  }
  assert.deepEqual(payload.sides.map((side) => side.side), ['A', 'B']);
  assert.equal(payload.totalCount, 2);
  assert.equal(payload.scoredCount, 0);
  assert.match(payload.sides[0].variants[0].mp4.url, /^\/admin\/evals\/video-play\//);
  assert.doesNotMatch(JSON.stringify(payload), /blind-baseline|blind-candidate|baselineRun|candidateRun|before|after|artifactSha256|cost_source|verdict/i);
  assert.equal(JSON.stringify(payload).includes(hiddenMarker), false);
  assert.equal(payload.sides.flatMap((side) => side.variants[0].qc).some((check) => check.rawValue === undefined), true);
  assert.equal((await fetch(readUrl, { headers: headers(alice) })).status, 403);
  assert.equal((await fetch(`${app.baseUrl}/admin/evals/runs`, { headers: headers(admin) })).status, 423);
  assert.equal((await fetch(`${app.baseUrl}/admin/evals/compare/case?baselineRunId=${baseline.runId}&candidateRunId=${candidate.runId}&caseId=${baseline.caseId}`, { headers: headers(admin) })).status, 423);
  assert.equal((await jsonPost('/admin/evals/compare/blind/reveal', { reviewId })).status, 409);
  const scoreA = await jsonPost('/admin/evals/compare/blind/score', { reviewId, side: 'A', variantId: 'cut-a', score: 3, comment: 'First side' });
  assert.equal(scoreA.status, 200);
  const receiptA = await scoreA.json();
  assert.equal(receiptA.blind, true);
  assert.equal(receiptA.scoredCount, 1);
  assert.doesNotMatch(JSON.stringify(receiptA), /blind-baseline|blind-candidate|baselineRun|candidateRun|before|after|artifactSha256|runId/i);
  assert.equal((await jsonPost('/admin/evals/compare/blind/reveal', { reviewId })).status, 409);
  assert.equal((await jsonPost('/admin/evals/compare/blind/score', { reviewId, side: 'baseline', variantId: 'cut-a', score: 3, comment: 'Spoof' })).status, 400);
  const scoreB = await jsonPost('/admin/evals/compare/blind/score', { reviewId, side: 'B', variantId: 'cut-a', score: 4, comment: 'Second side' });
  assert.equal(scoreB.status, 200);
  assert.equal((await scoreB.json()).complete, true);
  const revealed = await jsonPost('/admin/evals/compare/blind/reveal', { reviewId });
  assert.equal(revealed.status, 200);
  const mapping = await revealed.json();
  assert.equal(mapping.baselineRunId, baseline.runId);
  assert.equal(mapping.candidateRunId, candidate.runId);
  assert.deepEqual(new Set(Object.values(mapping.mapping)), new Set(['baseline', 'candidate']));
  assert.equal((await jsonPost('/admin/evals/compare/blind/start', startInput)).status, 409);
  const detail = await fetch(`${app.baseUrl}/admin/evals/compare/case?baselineRunId=${baseline.runId}&candidateRunId=${candidate.runId}&caseId=${baseline.caseId}`, { headers: headers(admin) });
  assert.equal(detail.status, 200);
  assert.deepEqual((await detail.json()).videoScores.map((item) => item.blind), [true, true]);
});

test('video import and upload reject missing bytes, paths, URLs, unauthenticated access, and oversize media', async (t) => {
  const { app, mp4, png, admin, alice } = await setup(t);
  const good = manifest(mp4, png);
  assert.equal((await importRun(app.baseUrl, admin, good)).status, 404);
  assert.equal((await importRun(app.baseUrl, alice, good)).status, 403);
  assert.equal((await fetch(`${app.baseUrl}/admin/evals/video-runs/import`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(good),
  })).status, 401);
  for (const badId of ['/tmp/media.mp4', 'https://other.example/media.mp4', '../media.mp4']) {
    const bad = clone(good); bad.variants[0].artifacts.mp4.id = badId;
    assert.equal((await importRun(app.baseUrl, admin, bad)).status, 400);
  }
  const sensitive = clone(good); sensitive.variants[0].edlSummary.summary = 'Contact owner@example.test.';
  const sensitiveResult = await importRun(app.baseUrl, admin, sensitive);
  assert.equal(sensitiveResult.status, 400);
  assert.equal((await sensitiveResult.json()).code, 'VIDEO_MANIFEST_SENSITIVE');
  assert.equal((await upload(app.baseUrl, alice, mp4, 'video/mp4')).status, 403);
  const tooLarge = Buffer.alloc(MAX_COVER_BYTES + 1);
  const oversized = await upload(app.baseUrl, admin, tooLarge, 'image/png');
  assert.equal(oversized.status, 413);
  assert.equal((await upload(app.baseUrl, admin, png, 'text/plain')).status, 415);
  assert.equal((await upload(app.baseUrl, admin, mp4, 'image/png')).status, 415);
  const wrongDigest = await fetch(`${app.baseUrl}/admin/evals/video-media/staging/${'f'.repeat(64)}`, {
    method: 'PUT', headers: headers(admin, { 'content-type': 'video/mp4' }), body: mp4,
  });
  assert.equal(wrongDigest.status, 409);
});

test('failed imports remove staging and unbound objects, while age cleanup removes abandoned uploads', async (t) => {
  const { app, dir, mp4, png, admin } = await setup(t);
  const staging = path.join(dir, 'real-video-media', 'staging');
  const objects = path.join(dir, 'real-video-media', 'objects');
  assert.equal((await upload(app.baseUrl, admin, mp4, 'video/mp4')).status, 201);
  const failed = await importRun(app.baseUrl, admin, manifest(mp4, png));
  assert.equal(failed.status, 404);
  assert.equal(await exists(path.join(staging, sha(mp4))), false);
  assert.equal(await exists(path.join(objects, sha(mp4))), false);

  assert.equal((await upload(app.baseUrl, admin, png, 'image/png')).status, 201);
  const old = new Date(Date.now() - STAGING_TTL_MS - 1000);
  await utimes(path.join(staging, sha(png)), old, old);
  assert.equal((await upload(app.baseUrl, admin, mp4, 'video/mp4')).status, 201);
  assert.equal(await exists(path.join(staging, sha(png))), false);
});

test('a database import rollback collects every copied but unbound media object', async (t) => {
  const { app, dir, mp4, png, admin } = await setup(t);
  assert.equal((await upload(app.baseUrl, admin, mp4, 'video/mp4')).status, 201);
  assert.equal((await upload(app.baseUrl, admin, png, 'image/png')).status, 201);
  const db = new DatabaseSync(path.join(dir, 'eval-trace.sqlite'));
  try { db.exec("CREATE TRIGGER reject_fixture_video BEFORE INSERT ON eval_run_records WHEN NEW.id='synthetic-video-1' BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END"); }
  finally { db.close(); }
  const rejected = await importRun(app.baseUrl, admin, manifest(mp4, png));
  assert.equal(rejected.status, 500);
  for (const digest of [sha(mp4), sha(png)]) {
    assert.equal(await exists(path.join(dir, 'real-video-media', 'staging', digest)), false);
    assert.equal(await exists(path.join(dir, 'real-video-media', 'objects', digest)), false);
  }
  const list = await fetch(`${app.baseUrl}/admin/evals/runs`, { headers: headers(admin) });
  assert.equal((await list.json()).runs.some((run) => run.id === 'synthetic-video-1'), false);
});

test('startup reconciles an unbound object and expired staged upload after interruption', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-video-restart-'));
  const staging = path.join(dir, 'real-video-media', 'staging');
  const objects = path.join(dir, 'real-video-media', 'objects');
  await mkdir(staging, { recursive: true }); await mkdir(objects, { recursive: true });
  const stale = path.join(staging, 'a'.repeat(64)), orphan = path.join(objects, 'b'.repeat(64));
  const interruptedCopy = path.join(objects, `${'c'.repeat(64)}.00000000-0000-0000-0000-000000000000.tmp`);
  await writeFile(stale, 'old stage'); await writeFile(orphan, 'unbound object'); await writeFile(interruptedCopy, 'partial copy');
  const old = new Date(Date.now() - STAGING_TTL_MS - 1000);
  await utimes(stale, old, old);
  const app = createApplication({ dataDir: dir, provider: createReplayProvider(), evaluationJobs: null });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  await app.listen(0);
  assert.equal(await exists(stale), false);
  assert.equal(await exists(orphan), false);
  assert.equal(await exists(interruptedCopy), false);
});

test('upload streaming permits two active requests and rejects a third until they complete', async (t) => {
  const { app, dir, mp4, png, admin } = await setup(t);
  const url = `${app.baseUrl}/admin/evals/video-media/staging/${sha(mp4)}`;
  const held = () => {
    const req = httpRequest(url, { method: 'PUT', headers: headers(admin, { 'content-type': 'video/mp4' }) });
    const response = new Promise((resolve, reject) => {
      req.on('response', (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
    });
    req.write(mp4.subarray(0, 12));
    t.after(() => req.destroy());
    return { finish: () => req.end(mp4.subarray(12)), response };
  };
  const first = held(), second = held();
  const staging = path.join(dir, 'real-video-media', 'staging');
  let temporaryCount = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    temporaryCount = (await readdir(staging).catch((error) => error.code === 'ENOENT' ? [] : Promise.reject(error))).filter((name) => name.endsWith('.tmp')).length;
    if (temporaryCount === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(temporaryCount, 2);
  const third = await upload(app.baseUrl, admin, mp4, 'video/mp4');
  assert.equal(third.status, 429);
  assert.equal((await importRun(app.baseUrl, admin, manifest(mp4, png))).status, 409);
  first.finish(); second.finish();
  assert.deepEqual(await Promise.all([first.response, second.response]), [201, 201]);
  assert.equal((await upload(app.baseUrl, admin, png, 'image/png')).status, 201);
});
