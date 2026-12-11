import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

export const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
export const MAX_COVER_BYTES = 8 * 1024 * 1024;
export const MAX_CONCURRENT_VIDEO_UPLOADS = 2;
export const STAGING_TTL_MS = 24 * 60 * 60 * 1000;
const HASH_CHUNK_BYTES = 64 * 1024;
const MIME = new Set(['video/mp4', 'image/jpeg', 'image/png']);
const SHA = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARTIFACT_ID = /^artifacts\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(mp4|jpe?g|png)$/;
const MODEL_ID = /^(?!.*:\/\/)[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,159}$/;
const PATH_PREFIX_CHAR = /[A-Za-z0-9_./\\-]/u;
const PATH_STOP_CHAR = new Set("/\\'\"“”‘’，。;；:：、()（）[]【】{}<>!?！？");
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,16}$/u;
const UNSAFE_TEXT = /(?:https?:\/\/|file:\/\/|\/\/|[A-Za-z]:[\\/]|\.\.[\\/]|\\|\b(?:Bearer\s+|(?:password|passwd|secret|api[-_]?key|(?:access|refresh|auth)[-_]?token|token)\s*[:=：]\s*|sk-[A-Za-z0-9_-]{8,}))/iu;

function pathSegmentEnd(value, start) {
  let end = start;
  while (end < value.length && !/\s/u.test(value[end]) && !PATH_STOP_CHAR.has(value[end])) end++;
  return end;
}
function hasAbsolutePathShape(value) {
  for (let i = 0; i < value.length; i++) {
    const tildePath = value[i] === '~' && value[i + 1] === '/';
    const slashPath = value[i] === '/' && value[i - 1] !== '~';
    if (!tildePath && !slashPath) continue;
    if (i > 0 && PATH_PREFIX_CHAR.test(value[i - 1])) continue;
    const firstStart = i + (tildePath ? 2 : 1);
    const firstEnd = pathSegmentEnd(value, firstStart);
    if (firstEnd === firstStart) continue;
    if (value[firstEnd] === '/' && pathSegmentEnd(value, firstEnd + 1) > firstEnd + 1) return true;
    if (FILE_EXTENSION.test(value.slice(firstStart, firstEnd))) return true;
  }
  return false;
}

function fail(status, code, message = code) {
  throw Object.assign(new Error(message), { status, code });
}
function invalid(where) { fail(400, 'INVALID_VIDEO_MANIFEST', `Invalid ${where} in real-video-run/v1 manifest.`); }
function object(value, keys, required, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !keys.includes(key)) || required.some((key) => !Object.hasOwn(value, key))) invalid(where);
}
function id(value, where) { if (typeof value !== 'string' || !ID.test(value)) invalid(where); }
function sha(value, where) { if (typeof value !== 'string' || !SHA.test(value)) invalid(where); }
function number(value, where, { min = 0, max = Infinity, integer = false, exclusive = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (integer && !Number.isSafeInteger(value)) ||
      (exclusive ? value <= min : value < min) || value > max) invalid(where);
}
function array(value, where, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(where);
}
function safeText(value, where, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value) ||
      hasAbsolutePathShape(value) || UNSAFE_TEXT.test(value)) invalid(where);
}
function unique(values, where) { if (new Set(values).size !== values.length) invalid(where); }

function artifact(value, where, type) {
  const keys = ['id', 'sha256', 'bytes', 'mime', 'width', 'height', ...(type === 'mp4' ? ['durationSec'] : [])];
  object(value, keys, keys, where);
  if (typeof value.id !== 'string' || !ARTIFACT_ID.test(value.id)) invalid(`${where}.id`);
  sha(value.sha256, `${where}.sha256`);
  if (type === 'mp4') {
    if (value.mime !== 'video/mp4' || !value.id.endsWith('.mp4')) invalid(`${where}.mime`);
    number(value.durationSec, `${where}.durationSec`, { min: 0, max: 3600, exclusive: true });
  } else {
    if (!['image/jpeg', 'image/png'].includes(value.mime) ||
        (value.mime === 'image/jpeg' && !/\.jpe?g$/.test(value.id)) ||
        (value.mime === 'image/png' && !value.id.endsWith('.png'))) invalid(`${where}.mime`);
  }
  number(value.bytes, `${where}.bytes`, { min: 1, max: type === 'mp4' ? MAX_VIDEO_BYTES : MAX_COVER_BYTES, integer: true });
  number(value.width, `${where}.width`, { min: 1, max: 16384, integer: true });
  number(value.height, `${where}.height`, { min: 1, max: 16384, integer: true });
}

/** Validate the public docs/reference/real-video-run-v1.schema.json contract and its security invariants. */
export function validateRealVideoRun(value) {
  object(value, ['schemaVersion', 'runId', 'caseId', 'provenance', 'agent', 'pack', 'models', 'sources', 'variants'],
    ['schemaVersion', 'runId', 'caseId', 'provenance', 'agent', 'pack', 'models', 'sources', 'variants'], 'manifest');
  if (value.schemaVersion !== 'real-video-run/v1') invalid('schemaVersion');
  id(value.runId, 'runId'); id(value.caseId, 'caseId');
  if (!['live-run', 'protocol-fixture'].includes(value.provenance)) invalid('provenance');
  for (const key of ['agent', 'pack']) {
    object(value[key], ['id', 'version'], ['id', 'version'], key);
    id(value[key].id, `${key}.id`); id(value[key].version, `${key}.version`);
  }
  array(value.models, 'models', 1, 16);
  for (const [i, model] of value.models.entries()) {
    object(model, ['role', 'id', 'revision'], ['role', 'id'], `models[${i}]`);
    id(model.role, `models[${i}].role`);
    if (typeof model.id !== 'string' || !MODEL_ID.test(model.id) || hasAbsolutePathShape(model.id) || UNSAFE_TEXT.test(model.id)) invalid(`models[${i}].id`);
    if (model.revision !== undefined) id(model.revision, `models[${i}].revision`);
  }
  unique(value.models.map((model) => model.role), 'models.role');
  array(value.sources, 'sources', 1, 100);
  for (const [i, source] of value.sources.entries()) {
    object(source, ['sha256', 'rightsDecision', 'privacyDecision'], ['sha256'], `sources[${i}]`);
    sha(source.sha256, `sources[${i}].sha256`);
    if (source.rightsDecision !== undefined && !['approved', 'unknown', 'blocked'].includes(source.rightsDecision)) invalid(`sources[${i}].rightsDecision`);
    if (source.privacyDecision !== undefined && !['masked', 'not-required', 'blocked'].includes(source.privacyDecision)) invalid(`sources[${i}].privacyDecision`);
  }
  unique(value.sources.map((source) => source.sha256), 'sources.sha256');
  array(value.variants, 'variants', 1, 10);
  const artifactIds = [], qcIds = [];
  for (const [i, variant] of value.variants.entries()) {
    const where = `variants[${i}]`;
    object(variant, ['variantId', 'edlSummary', 'artifacts', 'qc', 'cost', 'feishuMessageIds'],
      ['variantId', 'edlSummary', 'artifacts', 'qc', 'cost'], where);
    id(variant.variantId, `${where}.variantId`);
    object(variant.edlSummary, ['durationSec', 'clipCount', 'summary'], ['durationSec', 'clipCount', 'summary'], `${where}.edlSummary`);
    number(variant.edlSummary.durationSec, `${where}.edlSummary.durationSec`, { min: 0, max: 3600, exclusive: true });
    number(variant.edlSummary.clipCount, `${where}.edlSummary.clipCount`, { min: 1, max: 10000, integer: true });
    safeText(variant.edlSummary.summary, `${where}.edlSummary.summary`, 2000);
    object(variant.artifacts, ['mp4', 'cover'], ['mp4', 'cover'], `${where}.artifacts`);
    artifact(variant.artifacts.mp4, `${where}.artifacts.mp4`, 'mp4');
    artifact(variant.artifacts.cover, `${where}.artifacts.cover`, 'cover');
    artifactIds.push(variant.artifacts.mp4.id, variant.artifacts.cover.id);
    array(variant.qc, `${where}.qc`, 1, 100);
    for (const [j, result] of variant.qc.entries()) {
      object(result, ['id', 'rawValue', 'unit', 'verdict'], ['id', 'rawValue', 'verdict'], `${where}.qc[${j}]`);
      id(result.id, `${where}.qc[${j}].id`);
      if (result.rawValue !== null && typeof result.rawValue !== 'boolean') {
        if (typeof result.rawValue === 'number') number(result.rawValue, `${where}.qc[${j}].rawValue`, { min: -Infinity });
        else safeText(result.rawValue, `${where}.qc[${j}].rawValue`, 160);
      }
      if (result.unit !== undefined) id(result.unit, `${where}.qc[${j}].unit`);
      if (!['PASS', 'BLOCK'].includes(result.verdict)) invalid(`${where}.qc[${j}].verdict`);
      if (result.verdict === 'PASS' && result.rawValue === null) invalid(`${where}.qc[${j}].rawValue`);
      qcIds.push(`${variant.variantId}:${result.id}`);
    }
    object(variant.cost, ['amount', 'currency', 'cost_source', 'inputTokens', 'outputTokens'],
      ['amount', 'currency', 'cost_source'], `${where}.cost`);
    const cost = variant.cost;
    if (!['vendor_receipt', 'configured_rate', 'unpriced_tokens', 'unknown'].includes(cost.cost_source)) invalid(`${where}.cost.cost_source`);
    if (['unknown', 'unpriced_tokens'].includes(cost.cost_source)) {
      if (cost.amount !== null || cost.currency !== null) invalid(`${where}.cost`);
    } else {
      number(cost.amount, `${where}.cost.amount`, { max: 1e9 });
      if (typeof cost.currency !== 'string' || !/^[A-Z]{3}$/.test(cost.currency)) invalid(`${where}.cost.currency`);
    }
    if (cost.inputTokens !== undefined) number(cost.inputTokens, `${where}.cost.inputTokens`, { integer: true });
    if (cost.outputTokens !== undefined) number(cost.outputTokens, `${where}.cost.outputTokens`, { integer: true });
    if (variant.feishuMessageIds !== undefined) {
      array(variant.feishuMessageIds, `${where}.feishuMessageIds`, 0, 10);
      for (const messageId of variant.feishuMessageIds) id(messageId, `${where}.feishuMessageIds`);
      unique(variant.feishuMessageIds, `${where}.feishuMessageIds`);
    }
  }
  unique(value.variants.map((variant) => variant.variantId), 'variants.variantId');
  unique(artifactIds, 'artifacts.id');
  unique(qcIds, 'qc.id');
  return value;
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function sniff(bytes) {
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  return null;
}
async function mediaDirs(dataDir) {
  const root = path.join(dataDir, 'real-video-media');
  const staging = path.join(root, 'staging'), objects = path.join(root, 'objects');
  for (const dir of [root, staging, objects]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail(400, 'MEDIA_PATH_REJECTED');
  }
  return { staging, objects };
}
async function writeChunk(file, chunk) {
  let written = 0;
  while (written < chunk.length) {
    const result = await file.write(chunk, written, chunk.length - written);
    if (!result.bytesWritten) fail(500, 'MEDIA_WRITE_FAILED');
    written += result.bytesWritten;
  }
}
async function hashFile(file, size, copyTo = null) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const prefix = Buffer.alloc(12);
  let position = 0, prefixBytes = 0;
  while (position < size) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - position), position);
    if (!bytesRead) fail(409, 'MEDIA_INTEGRITY_FAILED');
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    if (prefixBytes < prefix.length) {
      prefixBytes += chunk.copy(prefix, prefixBytes, 0, prefix.length - prefixBytes);
    }
    if (copyTo) await writeChunk(copyTo, chunk);
    position += bytesRead;
  }
  return { sha256: hash.digest('hex'), mime: sniff(prefix.subarray(0, prefixBytes)) };
}
async function openMedia(file, expected, verify = true) {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.code === 'ELOOP') fail(400, 'MEDIA_PATH_REJECTED');
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) fail(400, 'MEDIA_PATH_REJECTED');
    if (stat.size > MAX_VIDEO_BYTES || stat.size !== expected.bytes) fail(400, 'MEDIA_SIZE_MISMATCH');
    if (verify) {
      const actual = await hashFile(handle, stat.size);
      if (actual.sha256 !== expected.sha256 || actual.mime !== expected.mime) fail(409, 'MEDIA_INTEGRITY_FAILED');
    }
    return { handle, size: stat.size };
  } catch (error) { await handle.close(); throw error; }
}
async function verifiedFile(file, expected) {
  const opened = await openMedia(file, expected);
  if (!opened) return false;
  await opened.handle.close();
  return true;
}
async function copyVerifiedObject(staged, objects, ref) {
  const source = await openMedia(path.join(staged, ref.sha256), ref, false);
  if (!source) fail(404, 'MEDIA_NOT_STAGED');
  const target = path.join(objects, ref.sha256);
  const temporary = path.join(objects, `${ref.sha256}.${randomUUID()}.tmp`);
  let output;
  try {
    output = await open(temporary, 'wx', 0o600);
    const actual = await hashFile(source.handle, source.size, output);
    if (actual.sha256 !== ref.sha256 || actual.mime !== ref.mime) fail(409, 'MEDIA_INTEGRITY_FAILED');
    await output.close(); output = null;
    await rename(temporary, target);
  } finally {
    await source.handle.close();
    if (output) await output.close();
    await rm(temporary, { force: true });
  }
}

async function cleanupAbandonedVideoStaging(dataDir, now = Date.now()) {
  const { staging } = await mediaDirs(dataDir);
  for (const name of await readdir(staging)) {
    if (!SHA.test(name) && !/^[a-f0-9]{64}\.[a-f0-9-]+\.tmp$/.test(name)) continue;
    const file = path.join(staging, name);
    let stat;
    try { stat = await lstat(file); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (stat.mtimeMs <= now - STAGING_TTL_MS) await rm(file, { force: true });
  }
}
async function collectOrphanObjects(db, objects) {
  const bound = new Set(db.prepare('SELECT DISTINCT sha256 FROM real_video_media').all().map((row) => row.sha256));
  for (const name of await readdir(objects)) {
    if ((SHA.test(name) && !bound.has(name)) || /^[a-f0-9]{64}\.[a-f0-9-]+\.tmp$/.test(name)) {
      await rm(path.join(objects, name), { force: true });
    }
  }
}
export async function reconcileRealVideoMedia(db, dataDir, now = Date.now()) {
  const { objects } = await mediaDirs(dataDir);
  await cleanupAbandonedVideoStaging(dataDir, now);
  await collectOrphanObjects(db, objects);
}

/** Stage a raw file under a digest only; no client-supplied path reaches the filesystem. */
export async function stageRealVideoMedia(dataDir, req, sha256) {
  if (!SHA.test(sha256)) fail(400, 'INVALID_MEDIA_SHA');
  const mime = req.headers['content-type'];
  if (!MIME.has(mime)) fail(415, 'UNSUPPORTED_MEDIA_TYPE');
  const cap = mime === 'video/mp4' ? MAX_VIDEO_BYTES : MAX_COVER_BYTES;
  const declared = req.headers['content-length'] === undefined ? null : Number(req.headers['content-length']);
  if (declared !== null && (!Number.isSafeInteger(declared) || declared < 1)) fail(400, 'INVALID_MEDIA_LENGTH');
  if (declared > cap) fail(413, 'MEDIA_TOO_LARGE');
  const { staging } = await mediaDirs(dataDir);
  await cleanupAbandonedVideoStaging(dataDir);
  const target = path.join(staging, sha256);
  const temporary = path.join(staging, `${sha256}.${randomUUID()}.tmp`);
  let file, size = 0, prefixBytes = 0;
  const hash = createHash('sha256'), prefix = Buffer.alloc(12);
  try {
    file = await open(temporary, 'wx', 0o600);
    for await (const chunk of req) {
      size += chunk.length;
      if (size > cap) fail(413, 'MEDIA_TOO_LARGE');
      hash.update(chunk);
      if (prefixBytes < prefix.length) prefixBytes += chunk.copy(prefix, prefixBytes, 0, prefix.length - prefixBytes);
      await writeChunk(file, chunk);
    }
    if (!size || (declared !== null && size !== declared)) fail(400, 'INVALID_MEDIA_LENGTH');
    if (hash.digest('hex') !== sha256) fail(409, 'MEDIA_SHA_MISMATCH');
    if (sniff(prefix.subarray(0, prefixBytes)) !== mime) fail(415, 'MEDIA_MIME_MISMATCH');
    await file.close(); file = null;
    if (await verifiedFile(target, { sha256, bytes: size, mime })) return { sha256, bytes: size, mime, staged: true };
    await rename(temporary, target);
  } finally {
    if (file) await file.close();
    await rm(temporary, { force: true });
  }
  return { sha256, bytes: size, mime, staged: true };
}

export function ensureRealVideoSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS real_video_media (
      run_id TEXT NOT NULL REFERENCES eval_run_records(id) ON DELETE CASCADE,
      sha256 TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      PRIMARY KEY(run_id, sha256)
    );
    CREATE INDEX IF NOT EXISTS real_video_media_sha ON real_video_media(sha256);
  `);
}

/** Copy verified staged media into the owned store, then commit a comparison run and media bindings. */
export async function importRealVideoRun(db, dataDir, platform, user, rawManifest, now = Date.now()) {
  const { staging, objects } = await mediaDirs(dataDir);
  const stageShas = new Set();
  if (Array.isArray(rawManifest?.variants)) for (const variant of rawManifest.variants) {
    for (const ref of Object.values(variant?.artifacts || {})) if (SHA.test(ref?.sha256 || '')) stageShas.add(ref.sha256);
  }
  try {
    await cleanupAbandonedVideoStaging(dataDir, now);
    return await commitRealVideoRun(db, staging, objects, platform, user, rawManifest, now);
  } finally {
    await Promise.allSettled([...stageShas].map((sha256) => rm(path.join(staging, sha256), { force: true })));
    await collectOrphanObjects(db, objects);
  }
}
async function commitRealVideoRun(db, staging, objects, platform, user, rawManifest, now) {
  const manifest = validateRealVideoRun(rawManifest);
  if (platform?.redactor && JSON.stringify(platform.redactor.object(manifest)) !== JSON.stringify(manifest)) {
    fail(400, 'VIDEO_MANIFEST_SENSITIVE', 'Manifest contains sensitive text; redact it at the producer before import.');
  }
  if (db.prepare('SELECT id FROM eval_run_records WHERE id=?').get(manifest.runId)) fail(409, 'EVAL_RUN_EXISTS');
  const refs = new Map();
  for (const variant of manifest.variants) for (const ref of Object.values(variant.artifacts)) {
    const prior = refs.get(ref.sha256);
    if (prior && (prior.bytes !== ref.bytes || prior.mime !== ref.mime)) invalid('artifacts.sha256');
    refs.set(ref.sha256, ref);
  }
  for (const ref of refs.values()) {
    const target = path.join(objects, ref.sha256);
    if (await verifiedFile(target, ref)) continue;
    await copyVerifiedObject(staging, objects, ref);
  }
  const passed = manifest.variants.every((variant) => variant.qc.every((result) => result.verdict === 'PASS'));
  const costs = manifest.variants.map((variant) => variant.cost);
  const currencies = new Set(costs.map((cost) => cost.currency).filter(Boolean));
  const totalCost = costs.every((cost) => cost.amount !== null) && currencies.size === 1
    ? costs.reduce((sum, cost) => sum + cost.amount, 0) : null;
  const datasetSha256 = digest(Buffer.from(JSON.stringify({ caseId: manifest.caseId,
    sources: manifest.sources.map((source) => source.sha256).sort() })));
  const summary = {
    caseCount: 1, sampleCount: 1, videoVariantCount: manifest.variants.length,
    videoEvidence: manifest.provenance, qcPassed: passed,
    totalCost, currency: totalCost === null ? null : [...currencies][0],
    costSource: costs.map((cost) => cost.cost_source),
  };
  const caseRecord = {
    id: manifest.caseId, title: manifest.caseId, passed, passAllK: passed ? 1 : 0,
    passAtK: passed ? 1 : 0, successes: passed ? 1 : 0, total: 1,
    checks: manifest.variants.flatMap((variant) => variant.qc.map((result) => ({
      id: `${variant.variantId}:${result.id}`, label: result.id, pass: result.verdict === 'PASS',
      reason: `${result.rawValue ?? 'null'}${result.unit ? ` ${result.unit}` : ''}`,
    }))),
    failures: manifest.variants.flatMap((variant) => variant.qc.filter((result) => result.verdict === 'BLOCK').map((result) => `${variant.variantId}:${result.id}`)),
    output: manifest.variants.map((variant) => `${variant.variantId}: ${variant.edlSummary.summary}`).join('\n'),
    video: manifest,
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT id FROM eval_run_records WHERE id=?').get(manifest.runId)) fail(409, 'EVAL_RUN_EXISTS');
    db.prepare(`INSERT INTO eval_run_records
      (id,label,agent_id,variant,git_ref,provider,provenance,dataset_id,dataset_sha256,repeat_k,summary_json,cases_json,created_ms)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      manifest.runId, `${manifest.pack.id}@${manifest.pack.version}`, manifest.agent.id,
      `${manifest.agent.id}@${manifest.agent.version}`, null,
      manifest.provenance === 'live-run' ? 'external' : 'replay',
      manifest.provenance === 'live-run' ? 'external-agent' : 'replay-fixture',
      manifest.caseId, datasetSha256, 1, JSON.stringify(summary), JSON.stringify([caseRecord]), now,
    );
    const insertMedia = db.prepare('INSERT INTO real_video_media(run_id,sha256,mime,bytes) VALUES(?,?,?,?)');
    for (const ref of refs.values()) insertMedia.run(manifest.runId, ref.sha256, ref.mime, ref.bytes);
    platform?.audit?.(user.id, 'real_video_run_imported', { runId: manifest.runId, caseId: manifest.caseId,
      provenance: manifest.provenance, variantCount: manifest.variants.length });
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { kind: 'real-video-run/v1', runId: manifest.runId, caseId: manifest.caseId,
    datasetSha256, provenance: manifest.provenance, variantCount: manifest.variants.length };
}

function parseRange(header, size) {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return false;
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix < 1) return false;
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return false;
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

/** Stream committed media after a bounded-memory SHA check; HEAD sends headers only. */
export async function serveRealVideoMedia(db, dataDir, sha256, rangeHeader, res, head = false) {
  if (!SHA.test(sha256)) fail(404, 'MEDIA_NOT_FOUND');
  const ref = db.prepare('SELECT sha256,mime,bytes FROM real_video_media WHERE sha256=? LIMIT 1').get(sha256);
  if (!ref) fail(404, 'MEDIA_NOT_FOUND');
  const { objects } = await mediaDirs(dataDir);
  const opened = await openMedia(path.join(objects, sha256), ref);
  if (!opened) fail(404, 'MEDIA_NOT_FOUND');
  try {
    const range = parseRange(rangeHeader, opened.size);
    res.setHeader('accept-ranges', 'bytes');
    res.setHeader('cache-control', 'no-store');
    if (range === false) {
      res.setHeader('content-range', `bytes */${opened.size}`);
      fail(416, 'INVALID_MEDIA_RANGE');
    }
    const start = range?.start ?? 0, end = range?.end ?? opened.size - 1;
    if (range) res.setHeader('content-range', `bytes ${start}-${end}/${opened.size}`);
    res.writeHead(range ? 206 : 200, { 'content-type': ref.mime, 'content-length': end - start + 1 });
    if (head) res.end();
    else await pipeline(opened.handle.createReadStream({ start, end, autoClose: false }), res);
  } finally { await opened.handle.close(); }
}
