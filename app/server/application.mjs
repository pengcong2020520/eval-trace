import http from 'node:http';
import { claimApplicationLock } from './application-lock.mjs';
import { createKnowledgebase } from './knowledgebase.mjs';
import { createEvaluationJobs } from './evaluation-jobs.mjs';
import { createControlPlane } from './control-plane.mjs';
import { validateImage } from '../runtime/media.mjs';
import { validateDocChecks } from '../eval/doc-checks.mjs';
import { validateSliceMetadata } from '../eval/dataset.mjs';
import { validateRubric } from '../eval/calibration.mjs';
import { exportDatasetTarget } from '../eval/dataset-export.mjs';
import { createArtifactCapabilities, boundedEditDistance } from './artifact-capabilities.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, lstat, readdir, realpath, rm } from 'node:fs/promises';
import { mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 256 * 1024;
const ROOTS = new Set(['inputs', 'drafts', 'outputs']);
const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));
const DEMO_USERS = ['alice', 'bob', 'admin', 'eval_slot_01', 'eval_slot_02', 'eval_slot_03', 'eval_slot_04'];
const hash = (value) => createHash('sha256').update(value).digest('hex');
const json = (value) => JSON.stringify(value);
const parse = (value, fallback = null) => value ? JSON.parse(value) : fallback;

class HttpError extends Error {
  constructor(status, code, message = code) { super(message); Object.assign(this, { status, code }); }
}
const fail = (status, code, message) => { throw new HttpError(status, code, message); };
function string(value, name, max = 2000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400, 'INVALID_REQUEST', `${name} must contain 1..${max} characters.`);
  return value;
}
function safeCode(error) { return /^[A-Z][A-Z0-9_]{1,80}$/.test(error?.code || '') ? error.code : 'PROVIDER_FAILED'; }
function workspacePath(value = '', allowRoot = false) {
  if (typeof value !== 'string' || value.includes('\\') || value.includes('\0') || value.includes(':') || value.startsWith('/')) fail(400, 'PATH_REJECTED');
  if (!value && allowRoot) return '';
  const parts = value.split('/');
  if (!ROOTS.has(parts[0]) || parts.some((part) => !part || part === '.' || part === '..')) fail(400, 'PATH_REJECTED');
  return parts.join('/');
}

function parseTriageConfig(options = null) {
  const rawRev = options?.revisionThreshold ?? process.env.EVAL_TRIAGE_REVISION_THRESHOLD;
  const rawEdit = options?.editDistanceThreshold ?? process.env.EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD;
  const rawRate = options?.positiveSampleRate ?? process.env.EVAL_POSITIVE_SAMPLE_RATE;
  const revisionThreshold = rawRev === undefined || rawRev === null || rawRev === '' ? 3 : Number(rawRev);
  if (!Number.isSafeInteger(revisionThreshold) || revisionThreshold < 1) throw new TypeError('EVAL_TRIAGE_REVISION_THRESHOLD must be a positive integer');
  const editDistanceThreshold = rawEdit === undefined || rawEdit === null || rawEdit === '' ? 0.35 : Number(rawEdit);
  if (!Number.isFinite(editDistanceThreshold) || editDistanceThreshold <= 0 || editDistanceThreshold > 1) throw new TypeError('EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD must be a number in (0, 1]');
  const positiveSampleRate = rawRate === undefined || rawRate === null || rawRate === '' ? 0 : Number(rawRate);
  if (!Number.isFinite(positiveSampleRate) || positiveSampleRate < 0 || positiveSampleRate > 1) throw new TypeError('EVAL_POSITIVE_SAMPLE_RATE must be a number in [0, 1]');
  const positiveSampleSalt = typeof options?.positiveSampleSalt === 'string' && options.positiveSampleSalt.trim() ? options.positiveSampleSalt.trim() : 'eval-trace-positive-v1';
  return { revisionThreshold, editDistanceThreshold, positiveSampleRate, positiveSampleSalt };
}

/** A durable, loopback-first demonstrator. It provides no Linux uid sandbox. */
export function createApplication({ dataDir, provider, evalResetSecret = null, accounts = null, allowDemoAccounts = provider?.mode !== 'native', services = null, tokenLimit = 1000000, evaluationJobs = undefined,liveRunner=null,applicationLock=null,triage=null }) {
  if (!dataDir || typeof provider?.generate !== 'function') throw new TypeError('dataDir and provider.generate are required');
  const triageConfig = parseTriageConfig(triage);
  dataDir = path.resolve(dataDir);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = claimApplicationLock(dataDir, applicationLock);
  dataDir = lock.dataDir;
  let db, platform, knowledgebase, ownedEvaluationJobs;
  try {
  db = new DatabaseSync(path.join(dataDir, 'eval-trace.sqlite'));
  chmodSync(path.join(dataDir, 'eval-trace.sqlite'), 0o600);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, role TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tokens (digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tasks (owner_id TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id), status TEXT NOT NULL,
      step_index INTEGER NOT NULL DEFAULT 0, revise_count INTEGER NOT NULL DEFAULT 0, request_hash TEXT NOT NULL, prompt TEXT NOT NULL, revision TEXT NOT NULL DEFAULT '',
      attachments_json TEXT NOT NULL, storage_key TEXT NOT NULL, result_json TEXT, error_json TEXT, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
      PRIMARY KEY(owner_id,id));
    CREATE INDEX IF NOT EXISTS tasks_queue ON tasks(status,created_ms);
    CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL, step_index INTEGER NOT NULL,
      revise_count INTEGER NOT NULL, status TEXT NOT NULL, result_json TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
      previous_trace_id TEXT, previous_span_id TEXT, created_ms INTEGER NOT NULL, elapsed_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS feedback (owner_id TEXT NOT NULL, task_id TEXT NOT NULL, step_index INTEGER NOT NULL, rating TEXT NOT NULL, text TEXT NOT NULL,
      updated_ms INTEGER NOT NULL, PRIMARY KEY(owner_id,task_id,step_index));
    CREATE TABLE IF NOT EXISTS triage (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL, step_index INTEGER NOT NULL,
      trace_id TEXT, text TEXT NOT NULL, reasons_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_ms INTEGER NOT NULL,
      UNIQUE(owner_id,session_id,task_id,step_index));
    CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, queue_id TEXT UNIQUE NOT NULL REFERENCES triage(id), content_hash TEXT NOT NULL, case_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, state_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS eval_leases(owner_id TEXT PRIMARY KEY, lease_id TEXT NOT NULL, expires_ms INTEGER NOT NULL);
  `);
  const q = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  if (!all('PRAGMA table_info(tasks)').some((column) => column.name === 'agent_variant')) db.exec('ALTER TABLE tasks ADD COLUMN agent_variant TEXT');
  if (q("SELECT sql FROM sqlite_master WHERE name='triage'").sql.includes('UNIQUE(session_id,step_index)')) {
    db.exec(`PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;
      CREATE TEMP TABLE triage_copy AS SELECT * FROM triage; CREATE TEMP TABLE cases_copy AS SELECT * FROM cases;
      DROP TABLE cases; DROP TABLE triage;
      CREATE TABLE triage(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,step_index INTEGER NOT NULL,trace_id TEXT,text TEXT NOT NULL,reasons_json TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_ms INTEGER NOT NULL,UNIQUE(owner_id,session_id,task_id,step_index));
      CREATE TABLE cases(id TEXT PRIMARY KEY,queue_id TEXT UNIQUE NOT NULL REFERENCES triage(id),content_hash TEXT NOT NULL,case_json TEXT NOT NULL);
      INSERT INTO triage SELECT * FROM triage_copy; INSERT INTO cases SELECT * FROM cases_copy;
      DROP TABLE triage_copy; DROP TABLE cases_copy; COMMIT; PRAGMA foreign_keys=ON;`);
  }
  const providerMode = provider.mode || 'replay';
  function evalAuthorized(user, req) {
    if (!/^eval_slot_0[1-4]$/.test(user.username) || typeof evalResetSecret !== 'string' || evalResetSecret.length < 16) fail(403, 'EVAL_CAPABILITY_REQUIRED');
    const supplied = req.headers['x-eval-reset-secret'];
    const expected = Buffer.from(evalResetSecret), actual = Buffer.from(typeof supplied === 'string' ? supplied : '');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) fail(403, 'EVAL_CAPABILITY_REQUIRED');
  }
  function transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; } }

  try { transaction(() => {
    if (providerMode === 'native' && allowDemoAccounts && provider.evidenceMode !== 'protocol-fixture') throw new Error('Demo accounts are only allowed for explicitly labeled native protocol fixtures');
    const initialAccounts = allowDemoAccounts ? DEMO_USERS.map((username) => ({ username, role: username === 'admin' ? 'admin' : 'user', password: 'local-demo' })) : accounts || [];
    if (!allowDemoAccounts) {
      for (const user of all('SELECT * FROM users')) if (timingSafeEqual(scryptSync('local-demo', user.salt, 32), Buffer.from(user.password_hash, 'hex'))) throw new Error('Native startup refused an existing demo-password account. Rotate its credentials without deleting data.');
      if (!Array.isArray(initialAccounts) || initialAccounts.some((account) => !/^[a-z][a-z0-9_-]{0,79}$/.test(account.username) || !['user', 'admin'].includes(account.role) || typeof account.password !== 'string' || account.password.length < 16 || account.password.length > 512 || account.password === 'local-demo')) throw new Error('Native accounts require explicit roles and passwords of16..512 characters');
    }
    for (const { username, role, password } of initialAccounts) {
      if (q('SELECT id FROM users WHERE username=?', username)) continue;
      const salt = randomBytes(16).toString('hex');
      run('INSERT INTO users VALUES(?,?,?,?,?)', randomUUID(), username, role, salt, scryptSync(password, salt, 32).toString('hex'));
    }
    if (!allowDemoAccounts && !q("SELECT id FROM users WHERE role='admin'")) throw new Error('Native startup requires a preprovisioned administrator');
    // An interrupted provider may already have executed a side effect. Require explicit review.
    run("UPDATE tasks SET status='unconfirmed',error_json=?,updated_ms=? WHERE status='running'", json({ code: 'RUNTIME_RESTARTED', message: 'The server restarted during this step. Review before retrying.' }), Date.now());
    run('DELETE FROM tokens WHERE expires_ms<?', Date.now());
  }); } catch (error) { db.close(); throw error; }

  if(!all('PRAGMA table_info(events)').some(column=>column.name==='event_type'))db.exec("ALTER TABLE events ADD COLUMN event_type TEXT NOT NULL DEFAULT 'state'");
  db.exec('CREATE TABLE IF NOT EXISTS task_streams(owner_id TEXT NOT NULL,task_id TEXT NOT NULL,turn_id TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(owner_id,task_id))');
  platform = createControlPlane({ dataDir, db, provider, services, tokenLimit });
  evaluationJobs ??= evaluationJobs===null ? null : (ownedEvaluationJobs = createEvaluationJobs({dataDir,liveRunner,listCases:()=>all('SELECT case_json FROM cases ORDER BY rowid').map(row=>parse(row.case_json))}));
  knowledgebase=createKnowledgebase({dataDir});
  const previews = createArtifactCapabilities({ readFile: fileContents });
  const active = new Map();
  const resetting = new Set();
  const streams = new Map();
  const pendingRequests = new Set();
  let closing = false, closed = false, pumping = false, appBaseUrl = null;
  let closePromise;

  const publicUser = (user) => ({ id: user.id, username: user.username, role: user.role });
  function authenticate(req) {
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) fail(401, 'UNAUTHENTICATED');
    const user = q('SELECT u.* FROM users u JOIN tokens t ON t.user_id=u.id WHERE t.digest=? AND t.expires_ms>?', hash(authorization.slice(7)), Date.now());
    if (!user) fail(401, 'UNAUTHENTICATED');
    return user;
  }
  function requireAdmin(user) { if (user.role !== 'admin') fail(403, 'ADMIN_REQUIRED'); }
  function ownedSession(user, id) {
    string(id, 'threadId', 128);
    const session = q('SELECT * FROM sessions WHERE id=? AND owner_id=?', id, user.id);
    if (!session) fail(404, 'SESSION_NOT_FOUND');
    return session;
  }
  function ownedTask(user, body) {
    ownedSession(user, body.threadId);
    const task = q('SELECT * FROM tasks WHERE owner_id=? AND id=? AND session_id=?', user.id, string(body.taskId, 'taskId', 128), body.threadId);
    if (!task) fail(404, 'TASK_NOT_FOUND');
    return task;
  }
  const publicResult=value=>{const {input,...result}=parse(value,{});return result;};
  function streamAuthorized(res){return !res.authDigest || !!q('SELECT digest FROM tokens WHERE digest=? AND expires_ms>?',res.authDigest,Date.now());}
  function taskView(task) {
    return { id: task.id, taskId: task.id, threadId: task.session_id, status: task.status, stepIndex: task.step_index, reviseCount: task.revise_count,
      partialReply:q('SELECT text FROM task_streams WHERE owner_id=? AND task_id=?',task.owner_id,task.id)?.text || '',partialTurnId:q('SELECT turn_id FROM task_streams WHERE owner_id=? AND task_id=?',task.owner_id,task.id)?.turn_id || null,text: task.prompt, revision: task.revision, proposal:parse(task.proposal_json), createdAt: task.created_ms, updatedAt: task.updated_ms, error: parse(task.error_json), ...publicResult(task.result_json) };
  }
  function state(session) {
    const turns = all('SELECT * FROM turns WHERE session_id=? AND owner_id=? ORDER BY created_ms,rowid', session.id, session.owner_id).map((turn) => ({
      id: turn.id, turnId: turn.id, taskId: turn.task_id, status: turn.status, stepIndex: turn.step_index, reviseCount: turn.revise_count,
      traceId: turn.trace_id, spanId: turn.span_id, elapsedMs: turn.elapsed_ms, createdAt: turn.created_ms,
      links: turn.previous_trace_id ? [{ traceId: turn.previous_trace_id, spanId: turn.previous_span_id }] : [], ...publicResult(turn.result_json),
    }));
    return { session: { id: session.id, name: session.name, turns }, queue: { jobs: all('SELECT * FROM tasks WHERE session_id=? AND owner_id=? ORDER BY created_ms,rowid', session.id, session.owner_id).map(taskView) } };
  }
  function emitState(threadId) {
    if (closed) return;
    const session = q('SELECT * FROM sessions WHERE id=?', threadId);
    if (!session) return;
    const stateJson = json(state(session));
    const event = run('INSERT INTO events(session_id,state_json) VALUES(?,?)', threadId, stateJson);
    const eventId = Number(event.lastInsertRowid);
    run('DELETE FROM events WHERE session_id=? AND id NOT IN (SELECT id FROM events WHERE session_id=? ORDER BY id DESC LIMIT 200)', threadId, threadId);
    for (const res of streams.get(threadId) || []) {
      if(res.destroyed)continue;if(!streamAuthorized(res)){res.destroy();continue;}
      if (!res.write(`id: ${eventId}\nevent: state\ndata: ${stateJson}\n\n`)) res.destroy();
    }
  }

  async function workspaceRoot(userId) {
    const parent = path.join(dataDir, 'workspaces');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if ((await lstat(parent)).isSymbolicLink()) fail(400, 'PATH_REJECTED');
    const root = path.join(parent, userId);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if ((await lstat(root)).isSymbolicLink()) fail(400, 'PATH_REJECTED');
    for (const name of ['inputs', 'inputs/uploads', 'drafts', 'outputs']) {
      const directory = path.join(root, name);
      try { const stat = await lstat(directory); if (stat.isSymbolicLink() || !stat.isDirectory()) fail(400, 'PATH_REJECTED'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; await mkdir(directory, { mode: 0o700 }); }
    }
    return realpath(root);
  }
  async function safeFile(userId, relative, { allowRoot = false, allowMissingLeaf = false } = {}) {
    relative = workspacePath(relative, allowRoot);
    const root = await workspaceRoot(userId);
    const parts = relative ? relative.split('/') : [];
    let target = root;
    for (let index = 0; index < parts.length; index++) {
      target = path.join(target, parts[index]);
      try {
        const stat = await lstat(target);
        if (stat.isSymbolicLink()) fail(400, 'PATH_REJECTED');
        if (index < parts.length - 1 && !stat.isDirectory()) fail(400, 'PATH_REJECTED');
      } catch (error) {
        if (error.code === 'ENOENT' && allowMissingLeaf && index === parts.length - 1) return target;
        if (error.code === 'ENOENT') fail(404, 'FILE_NOT_FOUND');
        throw error;
      }
    }
    return target;
  }
  const imageMime=relative=>({png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'})[relative.split('.').at(-1).toLowerCase()];
  async function fileContents(userId, relative) {
    const file = await safeFile(userId, relative);
    const stat = await lstat(file);
    if (!stat.isFile()) fail(400, 'NOT_A_FILE');
    const mime=imageMime(relative);
    if(stat.size > (mime?5*1024*1024:MAX_BODY))fail(413,'FILE_TOO_LARGE');
    const bytes = await readFile(file);
    if(mime){const validated=validateImage(bytes,{mime});return {...validated,base64Content:bytes.toString('base64')};}
    return { content: bytes.toString('utf8'), sha256: hash(bytes), size: bytes.length };
  }
  async function captureAttachments(userId, attachments = []) {
    if (!Array.isArray(attachments) || attachments.length > 4) fail(400, 'INVALID_ATTACHMENTS');
    const seen = new Set();
    const captured = [];
    for (const attachment of attachments) {
      const relative = workspacePath(typeof attachment === 'string' ? attachment : attachment?.path);
      if (!relative.startsWith('inputs/uploads/') || seen.has(relative)) fail(400, 'INVALID_ATTACHMENTS');
      seen.add(relative);
      const file = await fileContents(userId, relative);
      if (attachment?.sha256 && attachment.sha256 !== file.sha256) fail(409, 'ATTACHMENT_CHANGED');
      if(file.kind==='image'){if(!provider.supportsImages)fail(415,'IMAGE_MODEL_UNSUPPORTED');captured.push({path:relative,kind:'image',mime:file.mime,sha256:file.sha256,base64Content:file.base64Content});}
      else captured.push({ path: relative, content: file.content, sha256: file.sha256 });
    }
    return captured;
  }

  function enqueueTriage({ ownerId, sessionId, taskId, stepIndex, traceId = null, reasons = [], text = '', overwriteText = false }) {
    const normalizedReasons = [...new Set(reasons.filter((reason) => typeof reason === 'string' && reason.trim()))];
    if (!normalizedReasons.length) return null;
    const safeText = platform.redactor.text(String(text || '')).slice(0, 4000);
    const existing = q('SELECT * FROM triage WHERE owner_id=? AND session_id=? AND task_id=? AND step_index=?', ownerId, sessionId, taskId, stepIndex);
    if (existing) {
      const mergedReasons = [...new Set([...parse(existing.reasons_json, []), ...normalizedReasons])];
      const nextText = overwriteText ? safeText : (existing.text || safeText);
      const nextTraceId = traceId || existing.trace_id || null;
      run('UPDATE triage SET trace_id=?,text=?,reasons_json=? WHERE id=?', nextTraceId, nextText, json(mergedReasons), existing.id);
      return { id: existing.id, created: false, reasons: mergedReasons };
    }
    const id = randomUUID();
    run('INSERT INTO triage(id,owner_id,task_id,session_id,step_index,trace_id,text,reasons_json,created_ms) VALUES(?,?,?,?,?,?,?,?,?)',
      id, ownerId, taskId, sessionId, stepIndex, traceId, safeText, json(normalizedReasons), Date.now());
    return { id, created: true, reasons: normalizedReasons };
  }
  function positiveSampleStratum(task) {
    const variant = task.agent_variant || 'default';
    const attachmentBucket = parse(task.attachments_json, []).length > 0 ? 'with-attachments' : 'text-only';
    const revisionBucket = task.revise_count > 0 ? 'revised' : 'direct';
    return `${variant}:${attachmentBucket}:${revisionBucket}`;
  }
  function shouldSamplePositive(task, stratum) {
    if (triageConfig.positiveSampleRate <= 0) return false;
    if (triageConfig.positiveSampleRate >= 1) return true;
    const digestBytes = createHash('sha256').update(json({
      salt: triageConfig.positiveSampleSalt,
      stratum,
      ownerId: task.owner_id,
      sessionId: task.session_id,
      taskId: task.id,
      stepIndex: task.step_index,
    })).digest();
    return digestBytes.readUInt32BE(0) / 0x100000000 < triageConfig.positiveSampleRate;
  }

  async function execute(task, controller) {
    const started = Date.now();
    run('DELETE FROM task_streams WHERE owner_id=? AND task_id=?',task.owner_id,task.id);
    const turnId = randomUUID(); let traceId = randomBytes(16).toString('hex'), spanId = randomBytes(8).toString('hex');
    const previous = q('SELECT trace_id,span_id FROM turns WHERE owner_id=? AND task_id=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', task.owner_id, task.id);
    let observationContext = provider.observability?.startStep({ ownerId: task.owner_id, threadId: task.session_id, step: task.step_index === 0 ? 'outline' : 'final', reviseCount: task.revise_count, queuedAtMs: task.updated_ms,
      environment: provider.evidenceMode === 'protocol-fixture' ? 'native-protocol-fixture' : 'production', previousTrace: previous ? { traceId: previous.trace_id, spanId: previous.span_id } : null,
      input: { text: task.prompt, attachments: parse(task.attachments_json, []).map(({ path, sha256 }) => ({ path, sha256 })) } });
    const endObservation = (outcome) => { if (!observationContext) return null; const context = observationContext; observationContext = null; return context.end(outcome); };
    let result, status,observedGeneration,failureUsage;
    try {
      const scene = await platform.beforeDispatch(task);
      const attachments = parse(task.attachments_json, []);
      for (const attachment of attachments) {
        if ((await fileContents(task.owner_id, attachment.path)).sha256 !== attachment.sha256) fail(409, 'ATTACHMENT_CHANGED');
      }
      const generated = observedGeneration = await provider.generate({ prompt: task.prompt, step: task.step_index === 0 ? 'outline' : 'final', revision: task.revision,
        attachments, ownerId: task.owner_id, threadId: task.session_id, taskId: task.id, reviseCount: task.revise_count, queuedAtMs: task.updated_ms, observationContext,
        previousTrace: previous ? { traceId: previous.trace_id, spanId: previous.span_id } : null,
        onDelta(delta){if(closing || controller.signal.aborted || delta.ownerId!==task.owner_id || delta.threadId!==task.session_id || delta.taskId!==task.id || typeof delta.text!=='string' || q('SELECT status FROM tasks WHERE owner_id=? AND id=?',task.owner_id,task.id)?.status!=='running')return;
          const partial=(q('SELECT text FROM task_streams WHERE owner_id=? AND task_id=?',task.owner_id,task.id)?.text || '')+delta.text;if(Buffer.byteLength(partial)>MAX_BODY)fail(413,'STREAM_OUTPUT_TOO_LARGE');
          run('INSERT INTO task_streams VALUES(?,?,?,?) ON CONFLICT(owner_id,task_id) DO UPDATE SET text=excluded.text,turn_id=excluded.turn_id',task.owner_id,task.id,delta.turnId || turnId,partial);
          const saved=run('INSERT INTO events(session_id,state_json,event_type) VALUES(?,?,?)',task.session_id,json(delta),'delta');const id=Number(saved.lastInsertRowid);
          run('DELETE FROM events WHERE session_id=? AND id NOT IN (SELECT id FROM events WHERE session_id=? ORDER BY id DESC LIMIT 200)',task.session_id,task.session_id);
          for(const res of streams.get(task.session_id) || [])if(!res.destroyed && (!streamAuthorized(res) || !res.write(`id: ${id}\nevent: delta\ndata: ${json(delta)}\n\n`)))res.destroy();},
        ...(task.agent_variant ? { variant: task.agent_variant } : {}), scene, ...(task.agent_hash ? { expectedDescriptorHash: task.agent_hash } : {}), signal: controller.signal });
      if (closing || controller.signal.aborted || q('SELECT status FROM tasks WHERE owner_id=? AND id=?', task.owner_id, task.id)?.status !== 'running') { endObservation({ status: 'ERROR', error: { code: 'TASK_CANCELLED' } }); return; }
      if (typeof generated?.text !== 'string' || !generated.text.trim() || Buffer.byteLength(generated.text) > MAX_BODY ||
          !Array.isArray(generated.tools) || !generated.tools.some((tool) => tool.name === 'skill_read' && tool.skillName === 'spec-writer' && tool.status === 'completed') ||
          !generated.usage || !Number.isFinite(generated.usage.inputTokens) || generated.usage.inputTokens < 0 ||
          !Number.isFinite(generated.usage.outputTokens) || generated.usage.outputTokens < 0 ||
          !((Number.isFinite(generated.usage.estimatedCost) && generated.usage.estimatedCost >= 0 && ['CNY','USD'].includes(generated.usage.currency)) ||
            (providerMode === 'native' && generated.usage.estimatedCost === null && generated.usage.currency === null && generated.usage.priced === false)) || typeof generated.usage.source !== 'string') {
        fail(502,'PROVIDER_CONTRACT_INVALID',!Array.isArray(generated?.tools) || !generated.tools.some(tool=>tool.name==='skill_read' && tool.skillName==='spec-writer' && tool.status==='completed')?'Required skill was not observed in this turn.':'Provider output or usage contract was invalid.');
      }
      if (!/^#\s+\S/m.test(generated.text)) fail(502, 'OUTPUT_FORMAT_INVALID');
      // A provider cannot replace its read-only source and still claim a valid completion.
      for (const attachment of attachments) {
        if ((await fileContents(task.owner_id, attachment.path)).sha256 !== attachment.sha256) fail(409, 'ATTACHMENT_CHANGED');
      }
      const relative = task.step_index === 0 ? `drafts/${task.storage_key}-outline-r${task.revise_count}.md` : `outputs/${task.storage_key}.md`;
      const destination = await safeFile(task.owner_id, relative, { allowMissingLeaf: true });
      if (closing || controller.signal.aborted || q('SELECT status FROM tasks WHERE owner_id=? AND id=?', task.owner_id, task.id)?.status !== 'running') { endObservation({ status: 'ERROR', error: { code: 'TASK_CANCELLED' } }); return; }
      try { await writeFile(destination, generated.text, { flag: 'wx', mode: 0o440 }); }
      catch (error) { if (error.code === 'EEXIST') fail(409, 'ARTIFACT_EXISTS'); throw error; }
      // Completion is checked against the bytes actually written, never provider narratives.
      const actual = await fileContents(task.owner_id, relative);
      if (!actual.content.trim() || actual.sha256 !== hash(generated.text)) fail(502, 'ARTIFACT_CHECK_FAILED');
      status = task.step_index === 0 ? 'waiting' : 'completed';
      const finishedObservation = endObservation({ output: actual.content }); if (finishedObservation) generated.observation = finishedObservation;
      if (generated.observation) { traceId = generated.observation.traceId; spanId = generated.observation.spanId; }
      result = { reply: actual.content, text: actual.content, tools: generated.tools, usage: generated.usage, traceId,
        artifacts: [{ path: relative, sha256: actual.sha256, size: actual.size }], checks: [{ name: 'file-exists', passed: true }, { name: 'format', passed: true }], mode: providerMode,
        ...(generated.observation ? { observation: generated.observation } : {}), ...(generated.variant ? { variant: generated.variant, agentHash: generated.agentHash, nativeThreadId: generated.nativeThreadId, nativeTurnId: generated.nativeTurnId, selectedModel: generated.selectedModel, modelSource: generated.modelSource } : {}) };
    } catch (error) {
      failureUsage=error.observedUsage;
      const failedObservation = endObservation({ status: 'ERROR', error }); if (failedObservation) error.observation = failedObservation;
      if (closing || controller.signal.aborted || q('SELECT status FROM tasks WHERE owner_id=? AND id=?', task.owner_id, task.id)?.status !== 'running') return;
      status = error.uncertain ? 'unconfirmed' : 'failed';
      if (error.observation) { traceId = error.observation.traceId; spanId = error.observation.spanId; }
      result = { reply: '', text: '', tools: [], artifacts: [], checks: [], traceId, error: { code: safeCode(error),detail:platform.redactor.text(String(error.message || '')).slice(0,2000), message: error.uncertain ? 'The native result is uncertain. Review before retrying.' : 'This step failed. No successful artifact was accepted.' }, mode: providerMode, ...(error.observation ? { observation: error.observation } : {}) };
    }
    if(result.error && (observedGeneration?.usage || failureUsage)){const usage=observedGeneration?.usage || failureUsage;if(Number.isSafeInteger(usage.inputTokens) && usage.inputTokens>=0 && Number.isSafeInteger(usage.outputTokens) && usage.outputTokens>=0 && typeof usage.source==='string' && ((Number.isFinite(usage.estimatedCost) && usage.estimatedCost>=0 && ['CNY','USD'].includes(usage.currency)) || (providerMode==='native' && usage.priced===false && usage.estimatedCost===null))){result.usage=platform.redactor.object(usage);result.observedTools=platform.redactor.object(observedGeneration?.tools || []);result.rejectedOutput=platform.redactor.text(String(observedGeneration?.text || '')).slice(0,MAX_BODY);result.selectedModel=observedGeneration?.selectedModel || null;result.modelSource=observedGeneration?.modelSource || null;}}
    result.input={text:task.prompt,revision:task.revision,attachments:parse(task.attachments_json,[])};
    const elapsed = Date.now() - started;
    transaction(() => {
      run('INSERT INTO turns VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', turnId, task.owner_id, task.id, task.session_id, task.step_index, task.revise_count,
        status, json(result), traceId, spanId, previous?.trace_id || null, previous?.span_id || null, started, elapsed);
      run('UPDATE tasks SET status=?,result_json=?,error_json=?,updated_ms=? WHERE owner_id=? AND id=?', status, json(result), result.error ? json(result.error) : null, Date.now(), task.owner_id, task.id);
      run('UPDATE sessions SET updated_ms=? WHERE id=?', Date.now(), task.session_id);
      const autoReasons = [];
      let autoText = '';
      if (status === 'failed') {
        autoReasons.push('task_failed');
        autoText = `Task failed: ${result.error?.code || 'PROVIDER_FAILED'}`;
      }
      if ((status === 'waiting' || status === 'completed') && task.revise_count >= triageConfig.revisionThreshold) {
        autoReasons.push('high_revision_count');
        autoText = autoText || `High revision count (${task.revise_count} >= ${triageConfig.revisionThreshold})`;
      }
      if (autoReasons.length) {
        enqueueTriage({ ownerId: task.owner_id, sessionId: task.session_id, taskId: task.id, stepIndex: task.step_index, traceId, reasons: autoReasons, text: autoText });
      } else if (status === 'completed' && triageConfig.positiveSampleRate > 0) {
        const hasNegativeSignal = !!q('SELECT id FROM triage WHERE owner_id=? AND session_id=? AND task_id=?', task.owner_id, task.session_id, task.id)
          || !!q("SELECT 1 FROM feedback WHERE owner_id=? AND task_id=? AND rating='down'", task.owner_id, task.id);
        if (!hasNegativeSignal) {
          const stratum = positiveSampleStratum(task);
          if (shouldSamplePositive(task, stratum)) {
            enqueueTriage({ ownerId: task.owner_id, sessionId: task.session_id, taskId: task.id, stepIndex: task.step_index, traceId, reasons: ['stratified_positive_sample'], text: `Stratified positive sample (${stratum})` });
          }
        }
      }
    });
    platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',task.owner_id,task.id));
    platform.turnFact(q('SELECT * FROM turns WHERE id=?',turnId));
    for(const artifact of result.artifacts || []) platform.queue(task.owner_id,'recordWorkspaceFact',artifact);
    emitState(task.session_id);
    if(status==='waiting' && task.step_index===0 && task.revise_count===0)platform.startShadow(task);
  }
  function pump() {
    if (closing || pumping) return;
    pumping = true;
    try {
      const queued=all("SELECT * FROM tasks WHERE status='queued' ORDER BY created_ms,rowid");platform.services.capacity.primaryQueueDepth=queued.length;
      for (const task of queued) {
        if (active.size >= 4) break;
        if (active.has(task.owner_id)) continue;
        // Unknown interrupted work pauses later tasks in the same session.
        if (q("SELECT id FROM tasks WHERE session_id=? AND status='unconfirmed'", task.session_id)) continue;
        const release=platform.services.capacity.reserve(task.owner_id);if(!release)continue;
        run("UPDATE tasks SET status='running',updated_ms=? WHERE owner_id=? AND id=? AND status='queued'", Date.now(), task.owner_id, task.id);
        const controller = new AbortController();
        const entry = { controller, taskId: task.id, promise: null };
        active.set(task.owner_id, entry);
        emitState(task.session_id);
        entry.promise = execute(task, controller).catch(() => {
          if (!closing) {
            transaction(() => {
              run("UPDATE tasks SET status='failed',error_json=?,updated_ms=? WHERE owner_id=? AND id=?", json({ code: 'RUNTIME_FAILED', message: 'The local runtime failed.' }), Date.now(), task.owner_id, task.id);
              enqueueTriage({ ownerId: task.owner_id, sessionId: task.session_id, taskId: task.id, stepIndex: task.step_index, reasons: ['task_failed'], text: 'Task failed: RUNTIME_FAILED' });
            });
            emitState(task.session_id);
          }
        }).finally(() => { release();active.delete(task.owner_id); if (!closing) queueMicrotask(pump); });
      }
    } finally { platform.services.capacity.primaryQueueDepth=q("SELECT COUNT(*) AS n FROM tasks WHERE status='queued'").n;pumping = false; }
  }

  async function body(req, raw = false, maxBytes=MAX_BODY) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > maxBytes) fail(413, 'BODY_TOO_LARGE'); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks);
    if (raw) return bytes;
    try { const value = JSON.parse(bytes.toString('utf8')); if (!value || Array.isArray(value) || typeof value !== 'object') fail(400, 'INVALID_JSON'); return value; }
    catch (error) { if (error instanceof HttpError) throw error; fail(400, 'INVALID_JSON'); }
  }
  async function optionalBody(req, maxBytes = MAX_BODY) {
    const bytes = await body(req, true, maxBytes);
    if (!bytes.length) return {};
    try { const value = JSON.parse(bytes.toString('utf8')); if (!value || Array.isArray(value) || typeof value !== 'object') fail(400, 'INVALID_JSON'); return value; }
    catch (error) { if (error instanceof HttpError) throw error; fail(400, 'INVALID_JSON'); }
  }
  function send(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(json(value));
  }

  async function proposeFor(user,source,input,{fromModel=false,signal=null}={}) {
      if(!(fromModel?['running','waiting','completed']:['waiting','completed']).includes(source.status))fail(409,'PROPOSAL_SOURCE_NOT_READY');
      if(!['write-spec','doc-architect','kb-submit-revision'].includes(input.workflow))fail(403,'PROPOSAL_PERMISSION_DENIED');
      const reason=string(input.reason,'reason',1000),params=input.params;
      let safeParams,text;if(input.workflow==='kb-submit-revision'){safeParams=knowledgebase.proposeRevision({actor:publicUser(user),id:params?.id || params?.documentId,expectedSha256:params?.expectedSha256,expectedRevision:params?.expectedRevision,content:params?.content});text=`Proposed revision of ${safeParams.documentId}`;}else{if(!params || typeof params.text!=='string')fail(400,'PROPOSAL_TEXT_REQUIRED');text=string(params.text,'text',2000);safeParams={text};}
      if(q("SELECT COUNT(*) AS n FROM tasks WHERE session_id=? AND status='proposed'",source.session_id).n>=3)fail(429,'PROPOSAL_LIMIT');
      const id=randomUUID(),binding=await platform.binding(user.id),at=Date.now();
      if(closing || signal?.aborted || !['running','waiting','completed'].includes(q('SELECT status FROM tasks WHERE owner_id=? AND id=?',user.id,source.id)?.status))fail(409,'PROPOSAL_SOURCE_NOT_READY');
      run('INSERT INTO tasks(owner_id,id,session_id,status,request_hash,prompt,attachments_json,storage_key,created_ms,updated_ms,proposal_json,agent_variant,agent_hash,experiment_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',user.id,id,source.session_id,'proposed',hash(json({sourceTaskId:source.id,text})),text,'[]',hash(`${user.id}:${id}`).slice(0,24),at,at,json({workflow:input.workflow,params:safeParams,reason,sourceTaskId:source.id}),binding.variant,binding.agentHash,input.workflow==='kb-submit-revision'?null:binding.experimentId);
      platform.audit(user.id,'proposal_created',{taskId:id,sourceTaskId:source.id});emitState(source.session_id);return {taskId:id,status:'proposed'};
  }

  async function approveKnowledgeProposal(actor,task){requireAdmin(actor);return platform.services.controlWrite(()=>{const proposal=parse(task.proposal_json);if(task.status!=='proposed' || proposal.workflow!=='kb-submit-revision')fail(409,'KNOWLEDGE_PROPOSAL_REQUIRED');const params=proposal.params;const current=knowledgebase.read(params.documentId);const document=current.sha256===params.contentSha256 && current.revision===params.expectedRevision+1?current:knowledgebase.applyRevision({actor:publicUser(actor),id:params.documentId,expectedSha256:params.expectedSha256,expectedRevision:params.expectedRevision,content:params.content,proposalHash:params.proposalHash});
    const result={reply:'# Knowledgebase revision approved',artifacts:[],checks:[{name:'approved-revision-hash',passed:true}],knowledgeRevision:{id:document.id,sha256:document.sha256,revision:document.revision}};run('UPDATE tasks SET status=?,result_json=?,updated_ms=? WHERE owner_id=? AND id=?','completed',json(result),Date.now(),task.owner_id,task.id);platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',task.owner_id,task.id));platform.audit(actor.id,'knowledge_revision_approved',{taskId:task.id,ownerId:task.owner_id,documentId:document.id,sha256:document.sha256,revision:document.revision});emitState(task.session_id);return {taskId:task.id,approved:true,document:result.knowledgeRevision};});}

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;
    res.setHeader('x-content-type-options', 'nosniff');
    if (closing) fail(503, 'SERVER_CLOSING');
    if (req.method==='GET' && url.pathname.startsWith('/preview/')) {
      const file=await previews.read(url.pathname.slice('/preview/'.length));
      res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; sandbox; frame-ancestors 'self'"});return res.end(file.content);
    }
    if (route === 'GET /health') return send(res, 200, { status: 'ok', mode: providerMode, version: '0.2.0', sandbox: provider.sandbox || 'demo-only', evidenceMode: provider.evidenceMode || 'protocol-fixture', authMode: allowDemoAccounts ? 'demo' : 'preprovisioned', availableVariants: provider.availableVariants || [], capabilities: { evalLease: true, evalReset: typeof evalResetSecret === 'string' && evalResetSecret.length >= 16 } });
    if (route === 'GET /demo-scenario') return send(res, 200, provider.scenario || { prompt: '', revision: '', attachments: [] });
    if (req.method === 'GET' && ['/', '/index.html', '/app.js', '/console-views.js', '/styles.css'].includes(url.pathname)) {
      const filename = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      try {
        const content = await readFile(path.join(WEB_DIR, filename));
        res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
        res.writeHead(200, { 'content-type': filename.endsWith('.js') ? 'text/javascript; charset=utf-8' : filename.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(content);
      } catch (error) { if (error.code === 'ENOENT') fail(404, 'FILE_NOT_FOUND'); throw error; }
    }
    if (route === 'POST /auth/login') {
      const input = await body(req);
      const user = q('SELECT * FROM users WHERE username=?', string(input.username, 'username', 80));
      if (typeof input.password !== 'string' || input.password.length > 512) fail(401, 'INVALID_CREDENTIALS');
      const actual = scryptSync(input.password, user?.salt || 'invalid-user', 32);
      if (!user || !timingSafeEqual(actual, Buffer.from(user.password_hash, 'hex'))) fail(401, 'INVALID_CREDENTIALS');
      const token = randomBytes(32).toString('base64url');
      run('INSERT INTO tokens VALUES(?,?,?)', hash(token), user.id, Date.now() + 24 * 60 * 60 * 1000);
      return send(res, 200, { token, user: publicUser(user), mode: providerMode });
    }
    const user = authenticate(req);
    if (providerMode === 'native' && /^eval_slot_0[1-4]$/.test(user.username) && ['POST', 'PUT', 'DELETE'].includes(req.method) && !['/eval/lease', '/auth/logout'].includes(url.pathname)) {
      evalAuthorized(user, req);
      const lease = q('SELECT * FROM eval_leases WHERE owner_id=?', user.id);
      if (!lease || lease.expires_ms <= Date.now() || lease.lease_id !== req.headers['x-eval-lease-id']) fail(409, 'EVAL_LEASE_REQUIRED');
    }
    if (resetting.has(user.id) && route !== 'GET /auth/me') fail(409, 'EVAL_SLOT_BUSY');
    if (route === 'POST /eval/lease') {
      evalAuthorized(user, req); const input = await body(req);
      const leaseId = string(input.leaseId, 'leaseId', 128), ttl = input.ttlMs;
      if (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > 300000) fail(400, 'INVALID_LEASE_TTL');
      const expiresAt = Date.now() + ttl;
      transaction(() => {
        const existing = q('SELECT * FROM eval_leases WHERE owner_id=?', user.id);
        if (existing && existing.lease_id !== leaseId && (existing.expires_ms > Date.now() || active.has(user.id) || q("SELECT id FROM tasks WHERE owner_id=? AND status IN ('queued','running')", user.id))) fail(409, 'EVAL_LEASE_CONFLICT');
        run('INSERT INTO eval_leases VALUES(?,?,?) ON CONFLICT(owner_id) DO UPDATE SET lease_id=excluded.lease_id,expires_ms=excluded.expires_ms', user.id, leaseId, expiresAt);
      });
      return send(res, 200, { leaseId, expiresAt });
    }
    if (route === 'DELETE /eval/lease') {
      evalAuthorized(user, req); const existing = q('SELECT * FROM eval_leases WHERE owner_id=?', user.id);
      if (!existing || existing.lease_id !== req.headers['x-eval-lease-id']) fail(409, 'EVAL_LEASE_CONFLICT');
      if (active.has(user.id) || q("SELECT id FROM tasks WHERE owner_id=? AND status IN ('queued','running')", user.id)) fail(409, 'EVAL_SLOT_BUSY');
      run('DELETE FROM eval_leases WHERE owner_id=?', user.id); return send(res, 200, { released: true });
    }
    if (route === 'GET /auth/me') return send(res, 200, { user: publicUser(user) });
    if (route === 'POST /auth/logout') {const digest=hash(req.headers.authorization.slice(7));run('DELETE FROM tokens WHERE digest=?',digest);for(const listeners of streams.values())for(const stream of listeners)if(stream.authDigest===digest)stream.destroy(); return send(res, 200, { revoked: true }); }
    if (route === 'GET /workbench') return send(res,200,platform.workbench(user.id,publicUser(user),active.size));
    if (route === 'GET /traces') return send(res,200,{traces:platform.traces(ownedSession(user,url.searchParams.get('threadId'))),source:providerMode==='replay'?'protocol-fixture':'observed-native-execution'});
    if (route === 'GET /usage') {
      const receipts=all('SELECT result_json FROM turns WHERE owner_id=?',user.id).map(turn=>parse(turn.result_json,{}));const missingUsage=providerMode==='native'?receipts.filter(turn=>turn.error && !turn.usage).length:0;const usage=receipts.map(turn=>turn.usage).filter(Boolean);
      const priced = usage.filter((item) => Number.isFinite(item.estimatedCost) && typeof item.currency === 'string');
      const currencies = [...new Set(priced.map((item) => item.currency))];
      return send(res, 200, { total: { inputTokens: usage.reduce((sum, item) => sum + item.inputTokens, 0), outputTokens: usage.reduce((sum, item) => sum + item.outputTokens, 0),
        estimatedCost: usage.length && missingUsage===0 && priced.length === usage.length && currencies.length === 1 ? priced.reduce((sum, item) => sum + item.estimatedCost, 0) : providerMode === 'replay' ? 0 : null,
        currency: currencies.length === 1 ? currencies[0] : providerMode === 'replay' ? 'CNY' : null, source: providerMode === 'replay' ? 'protocol-fixture' : 'observed-gateway-usage', unpricedRequests:missingUsage+usage.length - priced.length,
        costByCurrency: currencies.map((currency) => ({ currency, estimatedCost: priced.filter((item) => item.currency === currency).reduce((sum, item) => sum + item.estimatedCost, 0) })) }, budget: platform.budget(user.id), mode: providerMode });
    }
    if (route === 'POST /eval/reset-workspace') {
      evalAuthorized(user, req);
      if (active.has(user.id) || q("SELECT id FROM tasks WHERE owner_id=? AND status IN ('queued','running')", user.id)) fail(409, 'EVAL_SLOT_BUSY');
      resetting.add(user.id);
      try {
        await provider.resetOwner?.(user.id);
        const root = await workspaceRoot(user.id);
        // Only server-selected roots are reset; neither body nor ownerId can choose a path.
        for (const name of ['inputs', 'drafts', 'outputs']) { await safeFile(user.id, name); await rm(path.join(root, name), { recursive: true, force: true }); }
        await workspaceRoot(user.id);
      } finally { resetting.delete(user.id); }
      return send(res, 200, { reset: true, ownerId: user.id, mode: providerMode });
    }
    if (route === 'POST /sessions') {
      const input = await body(req), id = randomUUID();
      const name = input.name === undefined ? '知识库导入方案' : string(input.name, 'name', 100);
      run('INSERT INTO sessions VALUES(?,?,?,?,?)', id, user.id, name, Date.now(), Date.now());
      platform.sessionFact(q('SELECT * FROM sessions WHERE id=?',id));
      return send(res, 201, { id });
    }
    if (route === 'GET /sessions') return send(res, 200, { sessions: all('SELECT * FROM sessions WHERE owner_id=? ORDER BY updated_ms DESC,rowid DESC', user.id).filter((session) => !url.searchParams.get('q') || session.name.includes(url.searchParams.get('q'))).map((session) => ({ id: session.id, name: session.name, updatedAt: session.updated_ms, replica_missing: false })) });
    if (route === 'GET /state') return send(res, 200, state(ownedSession(user, url.searchParams.get('threadId'))));
    if (route === 'GET /events') {
      const session = ownedSession(user, url.searchParams.get('threadId'));
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.authDigest=hash(req.headers.authorization.slice(7));res.flushHeaders();
      let listeners = streams.get(session.id); if (!listeners) streams.set(session.id, listeners = new Set()); listeners.add(res);
      const lastId = Number(req.headers['last-event-id'] || url.searchParams.get('lastEventId'));
      const saved = all('SELECT * FROM events WHERE session_id=? ORDER BY id', session.id);
      if (Number.isSafeInteger(lastId) && lastId > 0 && saved.some((event) => event.id === lastId)) {
        for (const event of saved.filter((event) => event.id > lastId)) res.write(`id: ${event.id}\nevent: ${event.event_type || 'state'}\ndata: ${event.state_json}\n\n`);
      } else {
        const latest = saved.at(-1);
        res.write(`id: ${latest?.id || 0}\nevent: state\ndata: ${json({ ...state(session), snapshot: true })}\n\n`);
      }
      const heartbeat = setInterval(() => { if(!streamAuthorized(res) || !res.write(': heartbeat\n\n')) res.destroy(); }, 10000);
      heartbeat.unref();
      res.on('close', () => { clearInterval(heartbeat); listeners.delete(res); if (!listeners.size) streams.delete(session.id); });
      return;
    }
    if (route === 'POST /messages') {
      const input = await body(req), session = ownedSession(user, input.threadId);
      const id = string(input.clientMessageId, 'clientMessageId', 128), prompt = string(input.text, 'text', MAX_BODY);
      if(!/^[A-Za-z0-9_.@:-]{1,128}$/.test(id))fail(400,'INVALID_TASK_ID');
      const variant = req.headers['x-eval-agent-variant'] || null;
      if (variant) { evalAuthorized(user, req); if (!provider.availableVariants?.includes(variant)) fail(400, 'INVALID_VARIANT'); }
      const attachments = await captureAttachments(user.id, input.attachments);
      const requestHash = hash(json({ threadId: session.id, prompt, attachments, variant }));
      const duplicate = q('SELECT * FROM tasks WHERE owner_id=? AND id=?', user.id, id);
      if (duplicate) { const legacy = variant === null ? hash(json({ threadId: session.id, prompt, attachments })) : null; if (duplicate.request_hash !== requestHash && duplicate.request_hash !== legacy) fail(409, 'IDEMPOTENCY_CONFLICT'); return send(res, 200, { taskId: id, duplicate: true }); }
      const binding=await platform.binding(user.id,variant);
      if(platform.budget(user.id).exceeded)fail(429,'BUDGET_EXHAUSTED');
      transaction(() => {
        if (q("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('queued','running')").n >= 200 || q("SELECT COUNT(*) AS n FROM tasks WHERE session_id=? AND status IN ('queued','running')", session.id).n >= 100) fail(429, 'QUEUE_FULL');
        run('INSERT INTO tasks(owner_id,id,session_id,status,request_hash,prompt,attachments_json,storage_key,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?)', user.id, id, session.id, 'queued', requestHash, prompt, json(attachments), hash(`${user.id}:${id}`).slice(0, 24), Date.now(), Date.now());
        run('UPDATE tasks SET agent_variant=?,agent_hash=?,experiment_id=? WHERE owner_id=? AND id=?',binding.variant,binding.agentHash,binding.experimentId,user.id,id);
        run('UPDATE sessions SET updated_ms=? WHERE id=?', Date.now(), session.id);
      });
      platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,id));
      emitState(session.id); queueMicrotask(pump);
      return send(res, 202, { taskId: id });
    }
    if (['POST /tasks/confirm', 'POST /tasks/revise', 'POST /tasks/cancel', 'POST /tasks/retry'].includes(route)) {
      const input = await body(req), task = ownedTask(user, input);
      if (route === 'POST /tasks/cancel') {
        if (['completed', 'cancelled'].includes(task.status)) fail(409, 'TASK_NOT_CANCELLABLE');
        run("UPDATE tasks SET status='cancelled',updated_ms=? WHERE owner_id=? AND id=?", Date.now(), user.id, task.id);
        const entry = active.get(user.id); if (entry?.taskId === task.id) entry.controller.abort();
      } else {
        if(task.status==='proposed') {
          if(route!=='POST /tasks/confirm')fail(409,'PROPOSAL_REQUIRES_CONFIRMATION');
          const proposal=parse(task.proposal_json);if(proposal.workflow==='kb-submit-revision')return send(res,200,await approveKnowledgeProposal(user,task));if(!['write-spec','doc-architect'].includes(proposal.workflow))fail(403,'PROPOSAL_PERMISSION_DENIED');
          if(platform.budget(user.id).exceeded)fail(429,'BUDGET_EXHAUSTED');
          run("UPDATE tasks SET status='queued',updated_ms=? WHERE owner_id=? AND id=?",Date.now(),user.id,task.id);
          platform.audit(user.id,'proposal_confirmed',{taskId:task.id});platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,task.id));emitState(task.session_id);queueMicrotask(pump);return send(res,202,{taskId:task.id,accepted:true});
        }
        const retry = route === 'POST /tasks/retry';
        if (retry ? !['failed', 'unconfirmed'].includes(task.status) : task.status !== 'waiting') fail(409, 'TASK_NOT_WAITING');
        if (route === 'POST /tasks/revise') {
          if (task.revise_count >= 10) fail(409, 'REVISE_LIMIT');
          run("UPDATE tasks SET status='queued',revision=?,revise_count=revise_count+1,error_json=NULL,updated_ms=? WHERE owner_id=? AND id=?", string(input.text, 'text'), Date.now(), user.id, task.id);
        } else if (route === 'POST /tasks/confirm') {
          run("UPDATE tasks SET status='queued',step_index=1,error_json=NULL,updated_ms=? WHERE owner_id=? AND id=?", Date.now(), user.id, task.id);
        } else run("UPDATE tasks SET status='queued',error_json=NULL,updated_ms=? WHERE owner_id=? AND id=?", Date.now(), user.id, task.id);
      }
      platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,task.id));
      platform.event(user.id,task.id,route.split('/').at(-1)==='retry'?'confirm':route.split('/').at(-1),`${route}:${task.step_index}:${task.revise_count}`);
      emitState(task.session_id); queueMicrotask(pump);
      return send(res, 202, { taskId: task.id, accepted: true });
    }
    if (route === 'PUT /workspace/files') {
      const relative = workspacePath(url.searchParams.get('path'));
      if (!/^inputs\/uploads\/[^/]+\.(md|txt|json|csv|png|jpe?g|gif|webp)$/i.test(relative)) fail(400, 'UPLOAD_PATH_REJECTED');
      const mime=imageMime(relative);if(mime && !provider.supportsImages)fail(415,'IMAGE_MODEL_UNSUPPORTED');
      const bytes = await body(req, true,mime?5*1024*1024:MAX_BODY);
      let validated=null;if(mime)validated=validateImage(bytes,{mime});else{
      if (!bytes.length || bytes.includes(0)) fail(400, 'INVALID_TEXT_UPLOAD');
      try { new TextDecoder('utf8', { fatal: true }).decode(bytes); } catch { fail(400, 'INVALID_TEXT_UPLOAD'); }}
      const destination = await safeFile(user.id, relative, { allowMissingLeaf: true });
      try { await writeFile(destination, bytes, { flag: 'wx', mode: 0o440 }); } catch (error) { if (error.code === 'EEXIST') fail(409, 'FILE_EXISTS'); throw error; }
      platform.queue(user.id,'recordWorkspaceFact',{path:relative,size:bytes.length,sha256:hash(bytes)});
      return send(res, 201, { path: relative, size: bytes.length, sha256: hash(bytes),...(validated || {}) });
    }
    if (route === 'GET /workspace/read') return send(res, 200, await fileContents(user.id, workspacePath(url.searchParams.get('path'))));
    if (route === 'GET /workspace') {
      const relative = workspacePath(url.searchParams.get('path') || '', true);
      const directory = await safeFile(user.id, relative, { allowRoot: true });
      if (!(await lstat(directory)).isDirectory()) fail(400, 'NOT_A_DIRECTORY');
      const entries = [];
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || (!relative && !ROOTS.has(entry.name))) continue;
        const entryPath = relative ? `${relative}/${entry.name}` : entry.name;
        const stat = await lstat(path.join(directory, entry.name));
        entries.push({ name: entry.name, path: entryPath, type: entry.isDirectory() ? 'directory' : 'file', size: stat.size,
          ...(entry.isFile() ? { sha256: hash(await readFile(await safeFile(user.id, entryPath))) } : {}) });
      }
      return send(res, 200, { entries: entries.sort((a, b) => a.name.localeCompare(b.name)) });
    }
    if (route === 'POST /tasks/feedback') {
      const input = await body(req), task = ownedTask(user, input);
      if (!['up', 'down'].includes(input.rating)) fail(400, 'INVALID_RATING');
      if (!['waiting', 'completed', 'failed'].includes(task.status)) fail(409, 'FEEDBACK_NOT_READY');
      if (input.text !== undefined && (typeof input.text !== 'string' || input.text.length > 4000)) fail(400, 'INVALID_REQUEST', 'Feedback text must contain at most 4000 characters.');
      const text = input.text || '';
      const lastTurn = q('SELECT trace_id FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', user.id, task.id, task.step_index);
      transaction(() => {
        run('INSERT INTO feedback VALUES(?,?,?,?,?,?) ON CONFLICT(owner_id,task_id,step_index) DO UPDATE SET rating=excluded.rating,text=excluded.text,updated_ms=excluded.updated_ms', user.id, task.id, task.step_index, input.rating, text, Date.now());
        if (input.rating === 'down') {
          enqueueTriage({ ownerId: user.id, sessionId: task.session_id, taskId: task.id, stepIndex: task.step_index, traceId: lastTurn?.trace_id || null, reasons: ['explicit_negative_feedback'], text, overwriteText: text.length > 0 });
        }
      });
      platform.event(user.id,task.id,input.rating==='down'?'rating_down':'rating_up',`rating:${task.step_index}`);
      if(input.rating==='down' && lastTurn?.trace_id && platform.services.worker){
        const item=q('SELECT * FROM triage WHERE owner_id=? AND session_id=? AND task_id=? AND step_index=?',user.id,task.session_id,task.id,task.step_index),turn=q('SELECT * FROM turns WHERE trace_id=?',lastTurn.trace_id);
        platform.queue(user.id,'enqueueBadcase',{threadId:task.session_id,taskId:task.id,stepIndex:task.step_index,traceId:lastTurn.trace_id,queueId:platform.services.annotationQueueId || 'local-review',snapshot:platform.snapshot(turn)});
      }
      return send(res, 200, { queued: input.rating === 'down' });
    }
    if (route === 'GET /admin/queue') {
      requireAdmin(user);
      return send(res, 200, { items: all('SELECT * FROM triage ORDER BY created_ms,rowid').map((item) => ({ id: item.id, queueId: item.id, taskId: item.task_id, threadId: item.session_id, stepIndex: item.step_index, traceId: item.trace_id, text: item.text, reasons: parse(item.reasons_json, []), status: item.status, createdAt: item.created_ms })) });
    }
    if (route === 'GET /admin/dataset') { requireAdmin(user); return send(res, 200, { cases: all('SELECT case_json FROM cases ORDER BY rowid').map((item) => parse(item.case_json)) }); }
    if (route === 'POST /admin/annotations') {
      requireAdmin(user);
      const input = await body(req), item = q('SELECT * FROM triage WHERE id=?', string(input.queueId, 'queueId', 128));
      if (!item) fail(404, 'QUEUE_ITEM_NOT_FOUND');
      if (input.verdict !== 0 && input.verdict !== 1) fail(400, 'BINARY_VERDICT_REQUIRED');
      const openNote = string(input.openNote, 'openNote', 4000), correctedOutput = string(input.correctedOutput, 'correctedOutput', 10000);
      if(input.targetDataset && !['regression','calibration'].includes(input.targetDataset))fail(400,'INVALID_DATASET_TARGET');
      const targetDataset = input.targetDataset || 'regression';
      const spec = input.assertionSpec;
      const isCalibrationL2 = targetDataset === 'calibration' && spec?.layer === 'L2';
      let assertionSpec;
      if (isCalibrationL2) {
        if (!['completed', 'waiting', 'failed'].includes(spec.expectedStatus)) fail(400, 'EXECUTABLE_ASSERTION_REQUIRED');
        let rubric;
        try { rubric = validateRubric(spec.rubric); } catch { fail(400, 'EXECUTABLE_ASSERTION_REQUIRED'); }
        assertionSpec = { layer: 'L2', expectedStatus: spec.expectedStatus, rubric };
      } else {
        if (!spec || spec.layer !== 'L1' || !['completed', 'waiting', 'failed'].includes(spec.expectedStatus) ||
            (spec.mustReadSkill !== undefined && typeof spec.mustReadSkill !== 'boolean' && typeof spec.mustReadSkill !== 'string') ||
            ['mustInclude', 'mustExclude'].some((key) => spec[key] !== undefined && (!Array.isArray(spec[key]) || spec[key].length > 20 || spec[key].some((value) => typeof value !== 'string' || !value || value.length > 2000))) ||
            (spec.checks !== undefined && validateDocChecks(spec.checks).length > 0)) fail(400, 'EXECUTABLE_ASSERTION_REQUIRED');
        assertionSpec = { layer: 'L1', expectedStatus: spec.expectedStatus, ...(spec.mustReadSkill ? { mustReadSkill: spec.mustReadSkill===true?'spec-writer':spec.mustReadSkill } : {}), mustInclude: spec.mustInclude || [], mustExclude: spec.mustExclude || [], ...(spec.checks ? { checks: spec.checks } : {}) };
      }
      let sliceMetadata = {};
      try { sliceMetadata = validateSliceMetadata(input); } catch { fail(400, 'INVALID_SLICE_METADATA'); }
      const reviewMode=input.mode || 'convergent';
      if(!['blind','convergent'].includes(reviewMode) || (reviewMode==='blind' && input.primaryFailure) || (input.primaryFailure!==undefined && !/^F[1-5]$/.test(input.primaryFailure)))fail(400,'INVALID_REVIEW_MODE');
      if(input.mode==='convergent' && input.verdict===0 && !input.primaryFailure)fail(400,'PRIMARY_FAILURE_REQUIRED');
      if(input.secondaryTags!==undefined && (!Array.isArray(input.secondaryTags) || input.secondaryTags.length>10 || input.secondaryTags.some(tag=>typeof tag!=='string' || tag.length>80)))fail(400,'INVALID_SECONDARY_TAGS');
      const review={mode:reviewMode,primaryFailure:input.primaryFailure || null,secondaryTags:input.secondaryTags || [],targetDataset,...sliceMetadata};
      const contentHash = hash(json({ verdict: input.verdict, openNote, correctedOutput, assertionSpec,...review }));
      const existing = q('SELECT * FROM cases WHERE queue_id=?', item.id);
      if (existing) { if (existing.content_hash !== contentHash) fail(409, 'ALREADY_ANNOTATED'); return send(res, 200, { case: parse(existing.case_json), duplicate: true }); }
      const task = q('SELECT * FROM tasks WHERE owner_id=? AND id=?', item.owner_id, item.task_id);
      const sourceTurn=q('SELECT * FROM turns WHERE trace_id=?',item.trace_id);const capturedInput=parse(sourceTurn?.result_json).input || {text:task.prompt,revision:task.revision,attachments:parse(task.attachments_json,[])};
      const regressionCase = { id: `regression-${randomUUID()}`, sourceQueueId: item.id, threadId: item.session_id, taskId: item.task_id, stepIndex: item.step_index, triageReasons: parse(item.reasons_json, []),
        candidateOutput:parse(sourceTurn?.result_json).reply || parse(sourceTurn?.result_json).rejectedOutput || '',reviewReceipt:{source:'authenticated-annotation',reviewerId:user.id,reviewedAt:new Date().toISOString()},verdict: input.verdict, openNote, correctedOutput, assertionSpec,...review,annotatorId:user.id, input: capturedInput, createdAt: Date.now(), evidence: providerMode==='replay'?'authenticated-annotation-on-protocol-fixture':'authenticated-annotation-on-live-model' };
      transaction(() => { run('INSERT INTO cases VALUES(?,?,?,?)', regressionCase.id, item.id, contentHash, json(regressionCase)); run("UPDATE triage SET status='annotated' WHERE id=?", item.id); });
      platform.audit(user.id,'annotation_saved',{caseId:regressionCase.id,...review});
      return send(res, 201, { case: regressionCase });
    }

    if(route==='GET /knowledgebase')return send(res,200,{documents:knowledgebase.search(url.searchParams.get('q') || '')});
    if(route.startsWith('GET /knowledgebase/'))return send(res,200,{document:knowledgebase.read(url.pathname.slice('/knowledgebase/'.length))});
    if(route==='GET /admin/proposals'){requireAdmin(user);return send(res,200,{proposals:all("SELECT * FROM tasks WHERE status='proposed'").filter(task=>parse(task.proposal_json).workflow==='kb-submit-revision').map(task=>({taskId:task.id,ownerId:task.owner_id,threadId:task.session_id,...parse(task.proposal_json)}))});}
    if(route==='POST /admin/proposals/confirm'){requireAdmin(user);const input=await body(req),task=q('SELECT * FROM tasks WHERE owner_id=? AND id=?',string(input.ownerId,'ownerId',128),string(input.taskId,'taskId',128));if(!task)fail(404,'TASK_NOT_FOUND');if(input.proposalHash!==parse(task.proposal_json).params?.proposalHash)fail(409,'PROPOSAL_HASH_MISMATCH');return send(res,200,await approveKnowledgeProposal(user,task));}
    if(route==='POST /tasks/propose'){const input=await body(req);return send(res,201,await proposeFor(user,ownedTask(user,{threadId:input.threadId,taskId:input.sourceTaskId}),input));}
    if(route==='POST /previews'){const input=await body(req);return send(res,201,await previews.issue(user.id,workspacePath(input.path)));}
    if(route==='POST /tasks/adopt'){
      const input=await body(req),task=ownedTask(user,input);if(task.status!=='completed')fail(409,'ADOPTION_TASK_NOT_COMPLETED');
      const artifact=parse(task.result_json).artifacts?.find(item=>item.path===input.path);if(!artifact)fail(403,'ADOPTION_ARTIFACT_NOT_OWNED');
      const file=await fileContents(user.id,workspacePath(input.path));if(input.sha256!==artifact.sha256 || file.sha256!==artifact.sha256)fail(409,'ADOPTION_HASH_MISMATCH');
      if(input.editedText!==undefined && (typeof input.editedText!=='string' || Buffer.byteLength(input.editedText)>MAX_BODY))fail(400,'INVALID_EDITED_OUTPUT');
      const existing=q('SELECT * FROM artifact_adoptions WHERE owner_id=? AND task_id=? AND path=?',user.id,task.id,input.path);
      if(existing)return send(res,200,{adopted:true,duplicate:true,sha256:existing.sha256,editDistance:existing.distance,editDistanceMethod:existing.method});
      const distance=boundedEditDistance(file.content,input.editedText ?? file.content);
      const lastTurn = q('SELECT trace_id FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', user.id, task.id, task.step_index);
      transaction(() => {
        run('INSERT INTO artifact_adoptions VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING',user.id,task.id,input.path,file.sha256,distance.value,distance.method,Date.now());
        if (typeof distance.value === 'number' && Number.isFinite(distance.value) && distance.value > triageConfig.editDistanceThreshold) {
          enqueueTriage({ ownerId: user.id, sessionId: task.session_id, taskId: task.id, stepIndex: task.step_index, traceId: lastTurn?.trace_id || null, reasons: ['high_edit_distance'], text: `High adoption edit distance (${distance.value.toFixed(3)} > ${triageConfig.editDistanceThreshold})` });
        }
      });
      platform.event(user.id,task.id,'artifact_adopted',`adopt:${input.path}`,distance.value===null?{}:{editDistance:distance.value});platform.audit(user.id,'artifact_adopted',{taskId:task.id,path:input.path,sha256:file.sha256,editDistance:distance.value});
      return send(res,200,{adopted:true,sha256:file.sha256,editDistance:distance.value,editDistanceMethod:distance.method});
    }
    if(route.startsWith('GET /admin/queue/')){requireAdmin(user);const item=q('SELECT * FROM triage WHERE id=?',url.pathname.slice('/admin/queue/'.length));if(!item)fail(404,'QUEUE_ITEM_NOT_FOUND');
      const task=q('SELECT * FROM tasks WHERE owner_id=? AND id=?',item.owner_id,item.task_id),turn=q('SELECT * FROM turns WHERE trace_id=?',item.trace_id);
      return send(res,200,{item:platform.redactor.object({id:item.id,queueId:item.id,taskId:item.task_id,threadId:item.session_id,stepIndex:item.step_index,reasons:parse(item.reasons_json,[]),status:item.status,text:item.text,input:{text:parse(turn?.result_json).input?.text || task?.prompt,revision:parse(turn?.result_json).input?.revision ?? task?.revision,attachments:(parse(turn?.result_json).input?.attachments || []).map(({path,sha256,kind,mime})=>({path,sha256,kind,mime}))},output:parse(turn?.result_json).reply || parse(turn?.result_json).rejectedOutput || '',snapshot:turn?platform.snapshot(turn):null,source:providerMode})});}
    if(route==='POST /admin/dataset/export'){requireAdmin(user);
      const input = await optionalBody(req);
      const queryTarget = url.searchParams.get('target');
      if (queryTarget && input.target !== undefined && input.target !== queryTarget) fail(400, 'INVALID_EXPORT_TARGET', 'Query and body target mismatch.');
      const target = input.target ?? queryTarget ?? 'all';
      const cases=all('SELECT case_json FROM cases ORDER BY rowid').map(row=>parse(row.case_json));
      if(!cases.length)fail(409,'REVIEWED_DATASET_EMPTY');
      const exported = exportDatasetTarget(cases, {
        target,
        ...(input.datasetVersion !== undefined ? { datasetVersion: input.datasetVersion } : {}),
        ...(input.ratios !== undefined ? { ratios: input.ratios } : {}),
        ...(input.minPerSplit !== undefined ? { minPerSplit: input.minPerSplit } : {}),
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
      });
      const sampleCount = exported.cases?.length ?? exported.records?.length ?? exported.counts?.total ?? cases.length;
      platform.audit(user.id,'dataset_exported',{target,sampleCount,sha256:exported.sha256});
      return send(res,200,exported);}
    if(route==='GET /admin/flywheel'){requireAdmin(user);return send(res,200,await platform.flywheel());}
    if(route==='GET /admin/audit'){requireAdmin(user);return send(res,200,platform.auditView());}
    if(route==='GET /admin/rollout'){requireAdmin(user);return send(res,200,await platform.rolloutView());}
    if(route==='GET /admin/ab-metrics'){requireAdmin(user);return send(res,200,await platform.abView());}
    if(route==='POST /admin/rollout/rollback'){requireAdmin(user);const input=await body(req),reason=string(input.reason,'reason',200);if(!await platform.services.store.loadPolicy('doc-architect'))fail(409,'ROLLOUT_POLICY_MISSING');
      const result=platform.services.rollout.emergencyRollback({agentId:'doc-architect',actor:publicUser(user),reason:hash(reason).slice(0,32)});platform.audit(user.id,'emergency_rollback',{reason,epoch:result.epoch});
      void result.persistence;return send(res,202,{localApplied:result.localApplied,rollbackEpoch:result.epoch,blockedHashes:result.hashes,persistence:{persisted:false,code:'PERSISTENCE_IN_PROGRESS'}});}
    if(route==='POST /admin/rollout/value'){requireAdmin(user);const input=await body(req);if(!['CNY','USD'].includes(input.currency) || !Number.isFinite(input.unitValue) || input.unitValue<=0 || input.unitValue>1e6)fail(400,'INVALID_UNIT_VALUE');const note=string(input.note,'note',1000);const policy=await platform.services.store.changePolicyAtomic('doc-architect',current=>{if(current.mode!=='off')fail(409,'VALUATION_REQUIRES_INACTIVE_EXPERIMENT');if(input.expectedRevision!==current.revision)fail(409,'ROLLOUT_REVISION_CONFLICT');return {...current,currency:input.currency,unitValue:input.unitValue,unitValueKnown:true};});platform.services.rollout.cache.delete('doc-architect');platform.audit(user.id,'unit_value_declared',{currency:input.currency,unitValue:input.unitValue,note});return send(res,200,{policy});}
    if(route==='POST /admin/rollout/advance'){requireAdmin(user);const input=await body(req),policy=await platform.services.rollout.policy('doc-architect');if(input.expectedRevision!==policy.revision)fail(409,'ROLLOUT_REVISION_CONFLICT');
      if(!platform.services.shadow)fail(409,'SHADOW_EXECUTOR_NOT_CONFIGURED');const result=await platform.services.rollout.advance({agentId:'doc-architect',actor:publicUser(user)});platform.audit(user.id,'rollout_advanced',{revision:result.revision});return send(res,200,{policy:result});}
    if(route==='POST /admin/rollout/promote'){requireAdmin(user);await body(req);const result=await platform.services.rollout.promote({agentId:'doc-architect',actor:publicUser(user)});platform.audit(user.id,'rollout_promoted',{reportDigest:result.report.digest});return send(res,200,result);}
    if(route==='GET /admin/evals'){requireAdmin(user);return send(res,200,evaluationJobs?.list() || {runs:[],capabilities:{L1:{available:false,reasonCodes:['EVALUATION_DRIVER_NOT_CONFIGURED']},security:{available:false,reasonCodes:['EVALUATION_DRIVER_NOT_CONFIGURED']},L2:{available:false,reasonCodes:['HUMAN_CALIBRATION_REQUIRED']},L3:{available:false,reasonCodes:['LIVE_BASELINE_REQUIRED']}},pareto:{available:false,reasonCodes:['LIVE_BASELINE_REQUIRED']}});}
    if(route==='POST /admin/evals'){requireAdmin(user);const input=await body(req);if(!evaluationJobs)fail(409,'EVALUATION_DRIVER_NOT_CONFIGURED');const result=await evaluationJobs.start(input.stage);platform.audit(user.id,'evaluation_started',{id:result.id,stage:input.stage});return send(res,202,{...result,run:result.run || result});}
    fail(404, 'ROUTE_NOT_FOUND');
  }

  const server = http.createServer((req, res) => {
    const pending = handle(req, res).catch((error) => {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      const expected = error instanceof HttpError || (Number.isInteger(error.status) && /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code || ''));
      send(res, expected ? error.status : 500, { code: expected ? error.code : 'INTERNAL_ERROR', error: { code: expected ? error.code : 'INTERNAL_ERROR', message: expected ? error.message : 'An internal error occurred.' } });
    }).finally(() => { pendingRequests.delete(pending); });
    pendingRequests.add(pending);
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return {
    get baseUrl() { return appBaseUrl; },
    async handleTool(context,tool,args){if(closing || context.signal?.aborted)fail(409,'TASK_CANCELLED');const user=q('SELECT * FROM users WHERE id=?',context.ownerId);if(!user)fail(403,'PARENT_TOOL_UNAVAILABLE');const source=ownedTask(user,{threadId:context.threadId,taskId:context.taskId});if(source.status!=='running')fail(409,'TASK_NOT_RUNNING');
      if(tool==='propose_task')return proposeFor(user,source,args,{fromModel:true,signal:context.signal});
      if(tool==='kb_search')return {documents:knowledgebase.search(args.query)};
      if(tool==='kb_read')return {document:knowledgebase.read(args.id)};
      if(tool==='kb_submit_revision')return proposeFor(user,source,{workflow:'kb-submit-revision',params:args,reason:args.reason},{fromModel:true,signal:context.signal});
      if(tool==='list_files'){const relative=workspacePath(args.path || '',true),directory=await safeFile(user.id,relative,{allowRoot:true});if(!(await lstat(directory)).isDirectory())fail(400,'NOT_A_DIRECTORY');return {entries:(await readdir(directory,{withFileTypes:true})).filter(item=>!item.isSymbolicLink() && (relative || ROOTS.has(item.name))).slice(0,200).map(item=>({name:item.name,type:item.isDirectory()?'directory':'file'}))};}
      fail(403,'PARENT_TOOL_UNAVAILABLE');},
    async proposeTask(context,input){if(closing || context.signal?.aborted)fail(409,'TASK_CANCELLED');const user=q('SELECT * FROM users WHERE id=?',context.ownerId);if(!user)fail(403,'PROPOSAL_PERMISSION_DENIED');const source=ownedTask(user,{threadId:context.threadId,taskId:context.taskId});return proposeFor(user,source,input,{fromModel:true,signal:context.signal});},
    async listen(port = 0, host = '127.0.0.1') {
      if (closing || server.listening) throw new Error('Application is closed or already listening');
      await platform.ready();
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
      const address = server.address(); appBaseUrl = `http://${host.includes(':') ? `[${host}]` : host}:${address.port}`;
      queueMicrotask(pump); return appBaseUrl;
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        let failure;
        try {
          for (const listeners of streams.values()) for (const res of listeners) res.destroy();
          for (const entry of active.values()) entry.controller.abort();
          const networkClosed = server.listening ? new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) : Promise.resolve();
          try { await provider.close?.(); } catch (error) { failure = error; }
          await Promise.allSettled([...active.values()].map((entry) => entry.promise));
          await networkClosed;
          await Promise.allSettled([...pendingRequests]);
          run("UPDATE tasks SET status='unconfirmed',error_json=?,updated_ms=? WHERE status='running'", json({ code: 'RUNTIME_RESTARTED', message: 'The server stopped during this step. Review before retrying.' }), Date.now());
        } catch (error) { failure ||= error; }
        // A failed journal update must still stop all service timers and drains.
        try {
          previews.clear();
          const cleanup = await Promise.allSettled([() => evaluationJobs?.close?.(), () => knowledgebase.close(), () => platform.close()].map(close => Promise.resolve().then(close)));
          failure ||= cleanup.find(result => result.status === 'rejected')?.reason;
          try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (error) { failure ||= error; }
        } finally {
          closed = true;
          try { db.close(); } catch (error) { failure ||= error; }
          try { lock.release(); } catch (error) { failure ||= error; }
        }
        if (failure) throw failure;
      })();
      return closePromise;
    },
  };
  } catch (error) {
    // Keep the lock until any constructed service has stopped draining facts.
    const cleanup = [platform && (() => platform.close()), ownedEvaluationJobs && (() => ownedEvaluationJobs.close())].filter(Boolean);
    try { knowledgebase?.close(); } catch {}
    if (cleanup.length) {
      void Promise.allSettled(cleanup.map(close => Promise.resolve().then(close))).finally(() => { try { db?.close(); } catch {} finally { lock.release(); } });
    } else { try { db?.close(); } catch {} finally { lock.release(); } }
    throw error;
  }
}
