import { createReleaseControl } from './release-control.mjs';
import { importRevision } from './acquisition-revisions.mjs';
import { operationsData, operationTrace, traceIndex, comparisonIndex } from './operations.mjs';
import { createBlindReview } from './blind-review.mjs';
import { agentStability } from './acquisition-stability.mjs';
import { importDiagnostics, diagnosticEvidence } from './acquisition-diagnostics.mjs';
import { traceAttribution, blindQueueItem, blindMaterial, isBlindView, reviewProgress } from './trace-attribution.mjs';
import http from 'node:http';
import { claimApplicationLock } from './application-lock.mjs';
import {
  ensureAcquisitionSchema, importAcquisition, acquisitionReceipt, acquisitionContext, sampleAcquisition
} from './acquisition.mjs';
import { createEvaluationJobs } from './evaluation-jobs.mjs';
import { createControlPlane } from './control-plane.mjs';
import { validateSliceMetadata } from '../eval/dataset.mjs';
import { validateRubric } from '../eval/calibration.mjs';
import { exportDatasetTarget } from '../eval/dataset-export.mjs';
import { validateDocChecks } from '../eval/doc-checks.mjs';
import { createArtifactCapabilities, boundedEditDistance } from './artifact-capabilities.mjs';
import { openDatabase } from '../data/sqlite-store.mjs';
import { DEFAULT_WORKFLOW_STEPS } from '../agents/catalogue.mjs';
import {
  MAX_GREEN_AUDIT_SAMPLE_COUNT,
  ensureTriageSchema,
  triagePolicy,
  sampleCompletedTask,
  isKnownL1Error,
  extractFinishReason,
  detectImplicitSignals,
  recordKnownL1Error,
  enqueueOrMergeTriage,
  refreshTriageTrace,
  recordSaturationAudit,
  formatTriageItem,
  rankUnlabelledQueue,
  sampleGreenBaseline,
  summarizeTriage,
} from './triage.mjs';
import { verifyCaseRedGreen } from '../eval/tdd-verify.mjs';
import { ensureRolloutSchema, createRolloutEngine } from './rollout.mjs';
import {
  MAX_IMPORT_BYTES,
  ensureComparisonSchema,
  importEvalRuns,
  listEvalRuns,
  compareRuns,
  getComparisonCaseDetail,
  saveComparisonReview,
  saveComparisonVideoScore,
  startBlindVideoReview,
  getBlindVideoReview,
  saveBlindVideoScore,
  revealBlindVideoReview,
  hasUnrevealedBlindVideoReview,
  getComparisonTriageContext,
  linkComparisonReviewCase,
} from './comparisons.mjs';
import {
  MAX_CONCURRENT_VIDEO_UPLOADS,
  ensureRealVideoSchema,
  reconcileRealVideoMedia,
  stageRealVideoMedia,
  importRealVideoRun,
  serveRealVideoMedia,
} from './real-video-runs.mjs';
import { randomUUID, randomBytes, createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, lstat, readdir, realpath, rm } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { createCore } from '../core/api.mjs';
import { backupBeforeUpgrade } from '../core/migration.mjs';
import { storeTurn } from '../core/trace-store.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 256 * 1024;
const ROOTS = new Set(['inputs', 'drafts', 'outputs']);
const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));
const DEMO_USERS = ['alice', 'bob', 'admin'];
const VIDEO_GRANT_TTL_MS = 5 * 60 * 1000;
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
function annotationSpec(spec, targetDataset, defaultSkill) {
  if (!spec || Array.isArray(spec) || typeof spec !== 'object') fail(400, 'EXECUTABLE_ASSERTION_REQUIRED');
  if (targetDataset === 'calibration') {
    const rubric = spec.rubric;
    if (spec.layer !== 'L2' || Object.keys(spec).some(key => !['layer', 'rubric'].includes(key)) ||
        !rubric || Array.isArray(rubric) || typeof rubric !== 'object' || Object.keys(rubric).some(key => !['id', 'version', 'instruction'].includes(key))) fail(400, 'CALIBRATION_RUBRIC_REQUIRED');
    try {
      return { layer: 'L2', rubric: validateRubric({
        id: string(rubric.id, 'rubric.id', 160).trim(), version: string(rubric.version, 'rubric.version', 80).trim(),
        instruction: string(rubric.instruction, 'rubric.instruction', 4000).trim(),
      }) };
    } catch { fail(400, 'CALIBRATION_RUBRIC_REQUIRED'); }
  }
  if (spec.layer !== 'L1' || !['completed', 'waiting', 'failed'].includes(spec.expectedStatus) ||
      Object.keys(spec).some(key => !['layer', 'expectedStatus', 'mustReadSkill', 'mustInclude', 'mustExclude', 'checks'].includes(key)) ||
      (spec.mustReadSkill !== undefined && typeof spec.mustReadSkill !== 'boolean' && (typeof spec.mustReadSkill !== 'string' || !spec.mustReadSkill.trim())) ||
      ['mustInclude', 'mustExclude'].some(key => spec[key] !== undefined && (!Array.isArray(spec[key]) || spec[key].length > 20 || spec[key].some(value => typeof value !== 'string' || !value.trim() || value.length > 2000))) ||
      (spec.checks !== undefined && validateDocChecks(spec.checks).length > 0) ||
      (!spec.mustReadSkill && !spec.mustInclude?.length && !spec.mustExclude?.length && !spec.checks?.length) ||
      (spec.mustReadSkill === true && !defaultSkill)) fail(400, 'EXECUTABLE_ASSERTION_REQUIRED');
  return { layer: 'L1', expectedStatus: spec.expectedStatus, ...(spec.mustReadSkill ? { mustReadSkill: spec.mustReadSkill === true ? defaultSkill : spec.mustReadSkill.trim() } : {}), mustInclude: spec.mustInclude || [], mustExclude: spec.mustExclude || [], ...(spec.checks ? { checks: spec.checks } : {}) };
}
function safeCode(error) { return /^[A-Z][A-Z0-9_]{1,80}$/.test(error?.code || '') ? error.code : 'PROVIDER_FAILED'; }
function workspacePath(value = '', allowRoot = false) {
  if (typeof value !== 'string' || value.includes('\\') || value.includes('\0') || value.includes(':') || value.startsWith('/')) fail(400, 'PATH_REJECTED');
  if (!value && allowRoot) return '';
  const parts = value.split('/');
  if (!ROOTS.has(parts[0]) || parts.some((part) => !part || part === '.' || part === '..')) fail(400, 'PATH_REJECTED');
  return parts.join('/');
}

/** A durable, loopback-first demonstrator. It provides no Linux uid sandbox. */
export function createApplication({ studio=null, dataDir, provider, accounts = null, allowDemoAccounts = true, services = null, transport = null, annotationQueueId = null, tokenLimit = 1000000, evaluationJobs = undefined,liveRunner=null,applicationLock=null, triage = {} }) {
  if (!dataDir || typeof provider?.generate !== 'function') throw new TypeError('dataDir and provider.generate are required');
  const policy = triagePolicy(triage);
  dataDir = path.resolve(dataDir);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = claimApplicationLock(dataDir, applicationLock);
  dataDir = lock.dataDir;
  let db, platform, ownedEvaluationJobs;
  try {
  db = openDatabase(dataDir);
  backupBeforeUpgrade(db, dataDir);
  db.exec(`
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
  ensureTriageSchema(db);
  ensureAcquisitionSchema(db);
  ensureRolloutSchema(db);
  ensureComparisonSchema(db);
  ensureRealVideoSchema(db);
  const providerMode = provider.mode || 'replay';
  const rollout = createRolloutEngine({ db, provider, instanceId: hash(dataDir).slice(0, 16) });
  function transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; } }

  try { transaction(() => {
    const initialAccounts = allowDemoAccounts ? DEMO_USERS.map((username) => ({ username, role: username === 'admin' ? 'admin' : 'user', password: 'local-demo' })) : accounts || [];
    if (!allowDemoAccounts) {
      for (const user of all('SELECT * FROM users')) if (timingSafeEqual(scryptSync('local-demo', user.salt, 32), Buffer.from(user.password_hash, 'hex'))) throw new Error('Configured authentication refused an existing demo-password account. Rotate its credentials without deleting data.');
      if (!Array.isArray(initialAccounts) || initialAccounts.some((account) => !/^[a-z][a-z0-9_-]{0,79}$/.test(account.username) || !['user', 'admin', 'reviewer'].includes(account.role) || typeof account.password !== 'string' || account.password.length < 16 || account.password.length > 512 || account.password === 'local-demo')) throw new Error('Configured accounts require explicit roles and passwords of 16..512 characters');
    }
    for (const { username, role, password } of initialAccounts) {
      if (q('SELECT id FROM users WHERE username=?', username)) continue;
      const salt = randomBytes(16).toString('hex');
      run('INSERT INTO users VALUES(?,?,?,?,?)', randomUUID(), username, role, salt, scryptSync(password, salt, 32).toString('hex'));
    }
    if (!allowDemoAccounts && !q("SELECT id FROM users WHERE role='admin'")) throw new Error('Configured authentication requires an administrator');
    // An interrupted provider may already have executed a side effect. Require explicit review.
    run("UPDATE tasks SET status='unconfirmed',error_json=?,updated_ms=? WHERE status='running'", json({ code: 'RUNTIME_RESTARTED', message: 'The server restarted during this step. Review before retrying.' }), Date.now());
    run('DELETE FROM tokens WHERE expires_ms<?', Date.now());
  }); } catch (error) { db.close(); throw error; }

  if(!all('PRAGMA table_info(events)').some(column=>column.name==='event_type'))db.exec("ALTER TABLE events ADD COLUMN event_type TEXT NOT NULL DEFAULT 'state'");
  db.exec('CREATE TABLE IF NOT EXISTS task_streams(owner_id TEXT NOT NULL,task_id TEXT NOT NULL,turn_id TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(owner_id,task_id))');
  platform = createControlPlane({ dataDir, db, provider, services, transport, annotationQueueId, tokenLimit });
  evaluationJobs ??= evaluationJobs===null ? null : (ownedEvaluationJobs = createEvaluationJobs({dataDir,db,liveRunner,listCases:()=>all('SELECT case_json FROM cases ORDER BY rowid').map(row=>parse(row.case_json))}));
  const releases = createReleaseControl({ db, rollout, platform, transaction, jobs: evaluationJobs });
  const core = createCore({ db, authenticate, body, platform });
  let watchdog, maintenance;
  function checkSafety() {
    try { releases.monitor(); }
    catch (error) { console.error('Rollout monitor failed', safeCode(error)); }
  }
  const blind = createBlindReview({db,platform,providerMode,transaction,allowDemoAccounts});
  const previews = createArtifactCapabilities({ readFile: fileContents });
  const active = new Map();
  const streams = new Map();
  const pendingRequests = new Set();
  let videoUploadCount = 0, videoImportActive = false;
  const videoGrants = new Map();
  const videoGrantKey = randomBytes(32);
  const videoGrantDigest = (grant) => createHmac('sha256', videoGrantKey).update(grant).digest('hex');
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
  function issueVideoGrant(user, sessionDigest, sha256) {
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) fail(400, 'INVALID_ARTIFACT_SHA');
    if (!q('SELECT sha256 FROM real_video_media WHERE sha256=? LIMIT 1', sha256)) fail(404, 'MEDIA_NOT_FOUND');
    const now = Date.now();
    for (const [digest, entry] of videoGrants) if (entry.expiresAt <= now) videoGrants.delete(digest);
    if (videoGrants.size >= 512) fail(429, 'MEDIA_GRANT_CAPACITY');
    const grant = randomBytes(32).toString('base64url');
    const expiresAt = now + VIDEO_GRANT_TTL_MS;
    videoGrants.set(videoGrantDigest(grant), { sha256, userId: user.id, sessionDigest, expiresAt });
    return { url: `/admin/evals/video-play/${grant}`, expiresAt };
  }
  async function importVideo(input, user) {
    if (videoImportActive || videoUploadCount) fail(409, 'MEDIA_IMPORT_BUSY');
    videoImportActive = true;
    try { return await importRealVideoRun(db, dataDir, platform, user, input); }
    finally { videoImportActive = false; }
  }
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
  function variantDescriptor(variantName = null) {
    const catalogue = provider.catalogue || provider.catalog;
    if (!catalogue?.variants) return null;
    return (variantName && catalogue.variants[variantName]) || catalogue.variants[catalogue.stable] || Object.values(catalogue.variants)[0] || null;
  }
  function workflowStepsFor(task = null) {
    const descriptor = variantDescriptor(task?.agent_variant);
    if (Array.isArray(descriptor?.steps) && descriptor.steps.length) return descriptor.steps;
    if (Array.isArray(provider.workflow?.steps) && provider.workflow.steps.length) return provider.workflow.steps;
    return DEFAULT_WORKFLOW_STEPS;
  }
  function allowedProposalWorkflows(task = null) {
    const descriptor = variantDescriptor(task?.agent_variant);
    return new Set(['write-spec', platform.agentId, descriptor?.workflow?.id, provider.workflow?.id].filter(Boolean));
  }
  function requiredSkillsFor(task) {
    const descriptor = variantDescriptor(task?.agent_variant);
    if (descriptor) {
      const skills = descriptor.requiredSkills ?? descriptor.skills.filter((skill) => skill.required !== false).map(({ id }) => id);
      return { explicit: true, skills };
    }
    if (Array.isArray(provider.requiredSkills)) {
      return { explicit: true, skills: provider.requiredSkills };
    }
    return { explicit: false, skills: [] };
  }
  function artifactPathFor(task, stepConfig, isFinalStep) {
    const writes = Array.isArray(stepConfig.writes) && stepConfig.writes.length ? stepConfig.writes : [isFinalStep ? 'outputs' : 'drafts'];
    const writesToOutputs = writes.includes('outputs');
    if (isFinalStep && writesToOutputs) {
      return stepConfig.confirm && task.revise_count > 0
        ? `outputs/${task.storage_key}-r${task.revise_count}.md`
        : `outputs/${task.storage_key}.md`;
    }
    const rootDir = writesToOutputs ? 'outputs' : 'drafts';
    return `${rootDir}/${task.storage_key}-${stepConfig.id}-r${task.revise_count}.md`;
  }
  function streamAuthorized(res){return !res.authDigest || !!q('SELECT digest FROM tokens WHERE digest=? AND expires_ms>?',res.authDigest,Date.now());}
  function taskView(task) {
    const steps = workflowStepsFor(task);
    const stepConfig = steps[task.step_index] || steps.at(-1);
    return { id: task.id, taskId: task.id, threadId: task.session_id, status: task.status, stepIndex: task.step_index, stepId: stepConfig.id, totalSteps: steps.length, reviseCount: task.revise_count,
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
  async function fileContents(userId, relative) {
    const file = await safeFile(userId, relative);
    const stat = await lstat(file);
    if (!stat.isFile()) fail(400, 'NOT_A_FILE');
    if(stat.size > MAX_BODY)fail(413,'FILE_TOO_LARGE');
    const bytes = await readFile(file);
    return { content: bytes.toString('utf8'), sha256: hash(bytes), size: bytes.length };
  }
  async function captureAttachments(userId, attachments = []) {
    if (!Array.isArray(attachments) || attachments.length > 4) fail(400, 'INVALID_ATTACHMENTS');
    const seen = new Set();
    const captured = [];
    for (const attachment of attachments) {
      const relative = workspacePath(typeof attachment === 'string' ? attachment : attachment?.path);
      if (!/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/i.test(relative) || seen.has(relative)) fail(400, 'INVALID_ATTACHMENTS');
      seen.add(relative);
      const file = await fileContents(userId, relative);
      if (attachment?.sha256 && attachment.sha256 !== file.sha256) fail(409, 'ATTACHMENT_CHANGED');
      captured.push({ path: relative, content: file.content, sha256: file.sha256 });
    }
    return captured;
  }

  async function execute(task, controller) {
    const started = Date.now();
    const steps = workflowStepsFor(task);
    const stepConfig = steps[task.step_index] || steps.at(-1);
    const stepId = stepConfig.id;
    const isFinalStep = task.step_index >= steps.length - 1;
    run('DELETE FROM task_streams WHERE owner_id=? AND task_id=?',task.owner_id,task.id);
    const turnId = randomUUID(); let traceId = randomBytes(16).toString('hex'), spanId = randomBytes(8).toString('hex');
    const previous = q('SELECT trace_id,span_id FROM turns WHERE owner_id=? AND task_id=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', task.owner_id, task.id);
    let observationContext = provider.observability?.startStep({ ownerId: task.owner_id, threadId: task.session_id, step: stepId, reviseCount: task.revise_count, queuedAtMs: task.updated_ms,
      environment: provider.evidenceMode === 'protocol-fixture' ? 'native-protocol-fixture' : 'production', previousTrace: previous ? { traceId: previous.trace_id, spanId: previous.span_id } : null,
      input: { text: task.prompt, attachments: parse(task.attachments_json, []).map(({ path, sha256 }) => ({ path, sha256 })) } });
    const endObservation = (outcome) => { if (!observationContext) return null; const context = observationContext; observationContext = null; return context.end(outcome); };
    let result, status, turnStatus, nextStepIndex = task.step_index, observedGeneration, failureUsage, knownFailure;
    try {
      const scene = await platform.beforeDispatch(task);
      const attachments = parse(task.attachments_json, []);
      for (const attachment of attachments) {
        if ((await fileContents(task.owner_id, attachment.path)).sha256 !== attachment.sha256) fail(409, 'ATTACHMENT_CHANGED');
      }
      // A rollback may have landed while this task waited in the queue or staged files.
      if (rollout.dispatchBlock(task)) fail(409, 'CANARY_ROLLED_BACK');
      const generated = observedGeneration = await provider.generate({ prompt: task.prompt, step: stepId, stepIndex: task.step_index, stepConfig, revision: task.revision,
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
      const skillPolicy = requiredSkillsFor(task);
      const completedSkills = new Set(
        (Array.isArray(generated?.tools) ? generated.tools : [])
          .filter((tool) => tool?.name === 'skill_read' && tool.status === 'completed' && typeof tool.skillName === 'string' && tool.skillName.trim())
          .map((tool) => tool.skillName),
      );
      const readDeclaredSkill = !Array.isArray(generated?.tools)
        ? false
        : skillPolicy.explicit
          ? skillPolicy.skills.every((skillId) => completedSkills.has(skillId))
          : completedSkills.size > 0;
      if (typeof generated?.text !== 'string' || !generated.text.trim() || Buffer.byteLength(generated.text) > MAX_BODY ||
          !readDeclaredSkill ||
          !(providerMode === 'external' && generated.usage === null) &&
          (!generated.usage || !Number.isFinite(generated.usage.inputTokens) || generated.usage.inputTokens < 0 ||
          !Number.isFinite(generated.usage.outputTokens) || generated.usage.outputTokens < 0 ||
          !((Number.isFinite(generated.usage.estimatedCost) && generated.usage.estimatedCost >= 0 && ['CNY','USD'].includes(generated.usage.currency)) ||
            (['native','external'].includes(providerMode) && generated.usage.estimatedCost === null && generated.usage.currency === null && generated.usage.priced === false)) || typeof generated.usage.source !== 'string')) {
        fail(502,'PROVIDER_CONTRACT_INVALID',!readDeclaredSkill?'Required skill declared by the agent was not observed in this turn.':'Provider output or usage contract was invalid.');
      }
      const stepChecks = Array.isArray(stepConfig.checks) ? stepConfig.checks : ['file-exists', 'format'];
      if (stepChecks.includes('format') && !/^#\s+\S/m.test(generated.text)) fail(502, 'OUTPUT_FORMAT_INVALID');
      // A provider cannot replace its read-only source and still claim a valid completion.
      for (const attachment of attachments) {
        if ((await fileContents(task.owner_id, attachment.path)).sha256 !== attachment.sha256) fail(409, 'ATTACHMENT_CHANGED');
      }
      const relative = artifactPathFor(task, stepConfig, isFinalStep);
      const destination = await safeFile(task.owner_id, relative, { allowMissingLeaf: true });
      if (closing || controller.signal.aborted || q('SELECT status FROM tasks WHERE owner_id=? AND id=?', task.owner_id, task.id)?.status !== 'running') { endObservation({ status: 'ERROR', error: { code: 'TASK_CANCELLED' } }); return; }
      try { await writeFile(destination, generated.text, { flag: 'wx', mode: 0o440 }); }
      catch (error) { if (error.code === 'EEXIST') fail(409, 'ARTIFACT_EXISTS'); throw error; }
      // Completion is checked against the bytes actually written, never provider narratives.
      const actual = await fileContents(task.owner_id, relative);
      if (!actual.content.trim() || actual.sha256 !== hash(generated.text)) fail(502, 'ARTIFACT_CHECK_FAILED');
      const shouldWait = stepConfig.confirm === true;
      const autoAdvance = !shouldWait && !isFinalStep;
      turnStatus = shouldWait ? 'waiting' : 'completed';
      status = shouldWait ? 'waiting' : isFinalStep ? 'completed' : 'queued';
      nextStepIndex = autoAdvance ? task.step_index + 1 : task.step_index;
      const finishedObservation = endObservation({ output: actual.content }); if (finishedObservation) generated.observation = finishedObservation;
      if (generated.observation) { traceId = generated.observation.traceId; spanId = generated.observation.spanId; }
      const passedChecks = [{ name: 'file-exists', passed: true }, ...(stepChecks.includes('format') ? [{ name: 'format', passed: true }] : [])];
      const finishReason = extractFinishReason(generated);
      result = { reply: actual.content, text: actual.content, tools: generated.tools, usage: generated.usage, ...(generated.telemetry ? { telemetry: generated.telemetry } : {}), ...(finishReason ? { finishReason } : {}), traceId, stepId,
        artifacts: [{ path: relative, sha256: actual.sha256, size: actual.size }], checks: passedChecks, mode: providerMode,
        ...(generated.observation ? { observation: generated.observation } : {}), ...(generated.variant ? { variant: generated.variant, agentHash: generated.agentHash, nativeThreadId: generated.nativeThreadId, nativeTurnId: generated.nativeTurnId, selectedModel: generated.selectedModel, modelSource: generated.modelSource } : {}) };
    } catch (error) {
      knownFailure = isKnownL1Error(error.code);
      failureUsage=error.observedUsage;
      const failedObservation = endObservation({ status: 'ERROR', error }); if (failedObservation) error.observation = failedObservation;
      if (closing || controller.signal.aborted || q('SELECT status FROM tasks WHERE owner_id=? AND id=?', task.owner_id, task.id)?.status !== 'running') return;
      status = error.uncertain ? 'unconfirmed' : 'failed';
      turnStatus = status;
      if (error.observation) { traceId = error.observation.traceId; spanId = error.observation.spanId; }
      result = { reply: '', text: '', tools: [], artifacts: [], checks: [], traceId, stepId, error: { code: safeCode(error),detail:platform.redactor.text(String(error.message || '')).slice(0,2000), message: error.uncertain ? 'The native result is uncertain. Review before retrying.' : 'This step failed. No successful artifact was accepted.' }, mode: providerMode, ...(error.observation ? { observation: error.observation } : {}) };
    }
    if(result.error && (observedGeneration?.usage || failureUsage)){const usage=observedGeneration?.usage || failureUsage;if(Number.isSafeInteger(usage.inputTokens) && usage.inputTokens>=0 && Number.isSafeInteger(usage.outputTokens) && usage.outputTokens>=0 && typeof usage.source==='string' && ((Number.isFinite(usage.estimatedCost) && usage.estimatedCost>=0 && ['CNY','USD'].includes(usage.currency)) || (providerMode==='native' && usage.priced===false && usage.estimatedCost===null))){result.usage=platform.redactor.object(usage);result.observedTools=platform.redactor.object(observedGeneration?.tools || []);result.rejectedOutput=platform.redactor.text(String(observedGeneration?.text || '')).slice(0,MAX_BODY);result.selectedModel=observedGeneration?.selectedModel || null;result.modelSource=observedGeneration?.modelSource || null;}}
    result.input={text:task.prompt,revision:task.revision,attachments:parse(task.attachments_json,[])};
    const elapsed = Date.now() - started;
    transaction(() => {
      run('INSERT INTO turns VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', turnId, task.owner_id, task.id, task.session_id, task.step_index, task.revise_count,
        turnStatus, json(result), traceId, spanId, previous?.trace_id || null, previous?.span_id || null, started, elapsed);
      run('UPDATE tasks SET status=?,step_index=?,result_json=?,error_json=?,updated_ms=? WHERE owner_id=? AND id=?', status, nextStepIndex, json(result), result.error ? json(result.error) : null, Date.now(), task.owner_id, task.id);
      run('UPDATE sessions SET updated_ms=? WHERE id=?', Date.now(), task.session_id);
      platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',task.owner_id,task.id));
      const completedTurn = q('SELECT * FROM turns WHERE id=?',turnId);
      storeTurn(db, completedTurn, core.redactor);
      platform.turnFact(completedTurn);
      for(const artifact of result.artifacts || []) platform.queue(task.owner_id,'recordWorkspaceFact',artifact);
      if (result.error) {
        if (knownFailure) {
          recordKnownL1Error(db, { ownerId: task.owner_id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, errorCode: result.error.code, traceId });
        } else {
          enqueueOrMergeTriage(db, {
            ownerId: task.owner_id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, traceId,
            reasons: [status === 'failed' ? 'task_failed' : 'task_unconfirmed'], text: result.error.code,
          });
        }
      } else {
        const implicitReasons = detectImplicitSignals(observedGeneration);
        if (implicitReasons.length) {
          enqueueOrMergeTriage(db, { ownerId: task.owner_id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, traceId, text: '', reasons: implicitReasons, sourceBucket: 'anomaly_funnel' });
        } else {
          refreshTriageTrace(db, { ownerId: task.owner_id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, traceId });
          if (status === 'completed') sampleCompletedTask(db, task, policy);
        }
      }
    });
    checkSafety();
    emitState(task.session_id);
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
        transaction(() => { run("UPDATE tasks SET status='running',updated_ms=? WHERE owner_id=? AND id=? AND status='queued'", Date.now(), task.owner_id, task.id); platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',task.owner_id,task.id)); });
        const controller = new AbortController();
        const entry = { controller, taskId: task.id, promise: null };
        active.set(task.owner_id, entry);
        emitState(task.session_id);
        entry.promise = execute(task, controller).catch(() => {
          if (!closing) {
            transaction(() => {
              run("UPDATE tasks SET status='failed',error_json=?,updated_ms=? WHERE owner_id=? AND id=?", json({ code: 'RUNTIME_FAILED', message: 'The local runtime failed.' }), Date.now(), task.owner_id, task.id);
              recordKnownL1Error(db, { ownerId: task.owner_id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, errorCode: 'RUNTIME_FAILED' });
            });
            emitState(task.session_id);
          }
        }).finally(() => { release();active.delete(task.owner_id); if (!closing) queueMicrotask(pump); });
      }
    } finally { platform.services.capacity.primaryQueueDepth=q("SELECT COUNT(*) AS n FROM tasks WHERE status='queued'").n;pumping = false; }
  }

  async function body(req, raw = false, maxBytes=MAX_BODY, allowEmpty = false) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > maxBytes) fail(413, 'BODY_TOO_LARGE'); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks);
    if (raw) return bytes;
    if (allowEmpty && !bytes.length) return {};
    try { const value = JSON.parse(bytes.toString('utf8')); if (!value || Array.isArray(value) || typeof value !== 'object') fail(400, 'INVALID_JSON'); return value; }
    catch (error) { if (error instanceof HttpError) throw error; fail(400, 'INVALID_JSON'); }
  }
  function send(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(json(value));
  }

  async function proposeFor(user,source,input,{fromModel=false,signal=null}={}) {
      if(!(fromModel?['running','waiting','completed']:['waiting','completed']).includes(source.status))fail(409,'PROPOSAL_SOURCE_NOT_READY');
      if(!allowedProposalWorkflows(source).has(input.workflow))fail(403,'PROPOSAL_PERMISSION_DENIED');
      const reason=string(input.reason,'reason',1000),params=input.params;
      if(!params || typeof params.text!=='string')fail(400,'PROPOSAL_TEXT_REQUIRED');const text=string(params.text,'text',2000),safeParams={text};
      if(q("SELECT COUNT(*) AS n FROM tasks WHERE session_id=? AND status='proposed'",source.session_id).n>=3)fail(429,'PROPOSAL_LIMIT');
      const id=randomUUID(),binding=await platform.binding(user.id),at=Date.now();
      if(closing || signal?.aborted || !['running','waiting','completed'].includes(q('SELECT status FROM tasks WHERE owner_id=? AND id=?',user.id,source.id)?.status))fail(409,'PROPOSAL_SOURCE_NOT_READY');
      transaction(() => { run('INSERT INTO tasks(owner_id,id,session_id,status,request_hash,prompt,attachments_json,storage_key,created_ms,updated_ms,proposal_json,agent_variant,agent_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',user.id,id,source.session_id,'proposed',hash(json({sourceTaskId:source.id,text})),text,'[]',hash(`${user.id}:${id}`).slice(0,24),at,at,json({workflow:input.workflow,params:safeParams,reason,sourceTaskId:source.id}),binding.variant,binding.agentHash); platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,id)); platform.audit(user.id,'proposal_created',{taskId:id,sourceTaskId:source.id}); });emitState(source.session_id);return {taskId:id,status:'proposed'};
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (closing) fail(503, 'SERVER_CLOSING');
    if (req.method==='GET' && url.pathname.startsWith('/preview/')) {
      const file=await previews.read(url.pathname.slice('/preview/'.length));
      res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; sandbox; frame-ancestors 'self'"});return res.end(file.content);
    }
    if (route === 'GET /health') return send(res, 200, { status: 'ok', mode: providerMode, version: '0.2.0', sandbox: provider.sandbox || 'directory-isolated', evidenceMode: provider.evidenceMode || 'protocol-fixture', authMode: allowDemoAccounts ? 'demo' : 'preprovisioned', availableVariants: provider.availableVariants || [], capabilities: { isolatedTrials: true, ...(studio ? {knowledge:true} : {}) } });
    if (route === 'GET /demo-scenario') return send(res, 200, provider.scenario || { prompt: '', revision: '', attachments: [] });
    if (req.method === 'GET' && ['/', '/index.html', '/app.js', '/console-views.js', '/styles.css','/demo-login.js','/review','/review.js','/review.css',...(studio ? ['/knowledge','/knowledge.js','/knowledge.css'] : []),'/consult','/consult.js','/consult.css','/consult-policy.js','/ops','/ops.js','/ops-traces.js','/ops.css','/pi-trace.js','/pi-trace.css','/trace-quality.js','/trace-quality.css'].includes(url.pathname)) {
      const filename = url.pathname === '/knowledge' ? 'knowledge.html' : url.pathname === '/consult' ? 'consult.html' : url.pathname === '/' ? 'index.html' : url.pathname === '/review' ? 'review.html' : url.pathname === '/ops' ? 'ops.html' : url.pathname.slice(1);
      try {
        const content = await readFile(filename==='consult-policy.js' ?
          new URL('../eval/acquisition/tcm/service.mjs',import.meta.url) : path.join(WEB_DIR,filename));
        res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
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
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/admin/evals/video-play/')) {
      res.setHeader('cache-control', 'no-store');
      if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') fail(403, 'MEDIA_GRANT_ORIGIN');
      const grant = url.pathname.slice('/admin/evals/video-play/'.length);
      if (!/^[A-Za-z0-9_-]{43}$/.test(grant)) fail(404, 'MEDIA_GRANT_NOT_FOUND');
      const digest = videoGrantDigest(grant);
      const entry = videoGrants.get(digest);
      if (!entry) fail(404, 'MEDIA_GRANT_NOT_FOUND');
      if (entry.expiresAt <= Date.now()) { videoGrants.delete(digest); fail(410, 'MEDIA_GRANT_EXPIRED'); }
      const issuer = q("SELECT u.id FROM users u JOIN tokens t ON t.user_id=u.id WHERE t.digest=? AND t.expires_ms>? AND u.role='admin'", entry.sessionDigest, Date.now());
      if (!issuer || issuer.id !== entry.userId) { videoGrants.delete(digest); fail(401, 'UNAUTHENTICATED'); }
      return serveRealVideoMedia(db, dataDir, entry.sha256, req.headers.range, res, req.method === 'HEAD');
    }
    if (url.pathname === '/v1/traces' || url.pathname.startsWith('/api/v1/')) {
      return send(res, 200, await core.handle(req, url, route));
    }
    const user = authenticate(req);
    const authDigest = hash(req.headers.authorization.slice(7));
    const localStudio=studio && req.headers.host===new URL(appBaseUrl).host &&
      (!req.headers.origin || req.headers.origin===appBaseUrl) && req.headers['sec-fetch-site']!=='cross-site';
    if (studio && url.pathname.startsWith('/admin/tcm/')) {
      requireAdmin(user);
      if (!localStudio) fail(403,'TCM_LOCAL_ONLY');
      try {
        return send(res,200,await studio.handle(authDigest,route,req.method==='POST' ? await body(req) : {},user.id));
      } catch(error) {
        if(error.code==='TCM_GENERATION_FAILED' && error.trace) return send(res,502,{code:error.code,trace:error.trace});
        throw error;
      }
    }
    if (url.pathname.startsWith('/reviews/')) {
      if (!['admin','reviewer'].includes(user.role)) fail(403,'REVIEWER_REQUIRED');
      if (route==='GET /reviews/queue') return send(res,200,blind.queue(user));
      if (route.startsWith('GET /reviews/items/')) return send(res,200,blind.detail(user,url.pathname.slice('/reviews/items/'.length)));
      if (route==='POST /reviews/draft' || route==='POST /reviews/confirm') {
        return send(res,200,blind.save(user,await body(req),route==='POST /reviews/confirm'));
      }
      fail(404,'NOT_FOUND');
    }
    if (user.role==='reviewer' && !['GET /auth/me','POST /auth/logout'].includes(route)) fail(403,'REVIEW_ONLY');
    if (route==='GET /admin/review-sets' || route.startsWith('GET /admin/review-sets/')) {
      requireAdmin(user);
      const key=url.pathname.split('/')[3];
      const result=blind.sets(key);
      if (key) platform.audit(user.id,'independent_reviews_exported',{rubricSha256:key,count:result.records.length});
      return send(res,200,result);
    }
    if (route === 'POST /admin/evals/video-media/grants') {
      requireAdmin(user);
      const input = await body(req);
      res.setHeader('cache-control', 'no-store');
      return send(res, 201, issueVideoGrant(user, authDigest, input?.sha256));
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/admin/evals/video-media/staging/')) {
      requireAdmin(user);
      if (videoImportActive) fail(409, 'MEDIA_IMPORT_BUSY');
      if (videoUploadCount >= MAX_CONCURRENT_VIDEO_UPLOADS) fail(429, 'MEDIA_UPLOAD_BUSY');
      videoUploadCount++;
      const sha256 = url.pathname.slice('/admin/evals/video-media/staging/'.length);
      try {
        const staged = await stageRealVideoMedia(dataDir, req, sha256);
        return send(res, 201, staged);
      } finally { videoUploadCount--; }
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/admin/evals/video-media/')) {
      requireAdmin(user);
      return serveRealVideoMedia(db, dataDir, url.pathname.slice('/admin/evals/video-media/'.length), req.headers.range, res, req.method === 'HEAD');
    }
    if (route === 'POST /admin/eval-trials') {
      requireAdmin(user);
      const id = randomUUID(), username = `eval_trial_${id.replaceAll('-', '')}`;
      const password = randomBytes(32).toString('base64url'), salt = randomBytes(16).toString('hex');
      run('INSERT INTO users VALUES(?,?,?,?,?)', id, username, 'user', salt, scryptSync(password, salt, 32).toString('hex'));
      await workspaceRoot(id);
      return send(res, 201, { id, username, password });
    }
    if (req.method === 'DELETE' && url.pathname.startsWith('/admin/eval-trials/')) {
      requireAdmin(user);
      const username = url.pathname.slice('/admin/eval-trials/'.length);
      if (!/^eval_trial_[a-f0-9]{32}$/.test(username)) fail(400, 'INVALID_TRIAL');
      const trial = q('SELECT id FROM users WHERE username=?', username);
      if (!trial) fail(404, 'TRIAL_NOT_FOUND');
      if (active.has(trial.id) || q("SELECT id FROM tasks WHERE owner_id=? AND status IN ('queued','running')", trial.id)) fail(409, 'TRIAL_BUSY');
      await provider.resetOwner?.(trial.id);
      await rm(path.join(dataDir, 'workspaces', trial.id), { recursive: true, force: true });
      transaction(() => {
        for (const table of ['outbox','platform_events','platform_usage','platform_turns','platform_tasks','platform_sessions','workspace_facts']) run(`DELETE FROM ${table} WHERE owner=?`, trial.id);
        run('DELETE FROM saturation_log WHERE queue_id IN (SELECT id FROM triage WHERE owner_id=?)', trial.id);
        run('DELETE FROM cases WHERE queue_id IN (SELECT id FROM triage WHERE owner_id=?)', trial.id);
        for (const table of ['artifact_adoptions','task_streams','feedback','known_l1_errors','triage','turns','tasks']) run(`DELETE FROM ${table} WHERE owner_id=?`, trial.id);
        run('DELETE FROM events WHERE session_id IN (SELECT id FROM sessions WHERE owner_id=?)', trial.id);
        run('DELETE FROM sessions WHERE owner_id=?', trial.id);
        run('DELETE FROM tokens WHERE user_id=?', trial.id);
        run('DELETE FROM users WHERE id=?', trial.id);
      });
      return send(res, 200, { deleted: true });
    }
    if (route === 'GET /auth/me') return send(res, 200, { user: publicUser(user) });
    if (route === 'POST /auth/logout') {studio?.forget(authDigest);const digest=hash(req.headers.authorization.slice(7));run('DELETE FROM tokens WHERE digest=?',digest);for(const listeners of streams.values())for(const stream of listeners)if(stream.authDigest===digest)stream.destroy(); return send(res, 200, { revoked: true }); }
    if (route === 'GET /workbench') return send(res,200,platform.workbench(user.id,publicUser(user),active.size));
    if (route === 'GET /traces') return send(res,200,{traces:platform.traces(ownedSession(user,url.searchParams.get('threadId'))),source:providerMode==='replay'?'protocol-fixture':providerMode==='external'?'observed-external-agent':'observed-native-execution'});
    if (route === 'GET /usage') {
      const receipts=all('SELECT result_json FROM turns WHERE owner_id=?',user.id).map(turn=>parse(turn.result_json,{}));const missingUsage=providerMode==='replay'?0:receipts.filter(turn=>!turn.usage).length;const usage=receipts.map(turn=>turn.usage).filter(Boolean);
      const priced = usage.filter((item) => Number.isFinite(item.estimatedCost) && typeof item.currency === 'string');
      const currencies = [...new Set(priced.map((item) => item.currency))];
      return send(res, 200, { total: { inputTokens: usage.reduce((sum, item) => sum + item.inputTokens, 0), outputTokens: usage.reduce((sum, item) => sum + item.outputTokens, 0),
        estimatedCost: usage.length && missingUsage===0 && priced.length === usage.length && currencies.length === 1 ? priced.reduce((sum, item) => sum + item.estimatedCost, 0) : providerMode === 'replay' ? 0 : null,
        currency: currencies.length === 1 ? currencies[0] : providerMode === 'replay' ? 'CNY' : null, source: providerMode === 'replay' ? 'protocol-fixture' : providerMode === 'external' ? 'observed-external-agent' : 'observed-gateway-usage', unpricedRequests:missingUsage+usage.length - priced.length,
        costByCurrency: currencies.map((currency) => ({ currency, estimatedCost: priced.filter((item) => item.currency === currency).reduce((sum, item) => sum + item.estimatedCost, 0) })) }, budget: platform.budget(user.id), mode: providerMode });
    }
    if (route === 'POST /sessions') {
      const input = await body(req), id = randomUUID();
      const name = input.name === undefined ? 'New evaluation session' : string(input.name, 'name', 100);
      const resolved = user.username.startsWith('eval_trial_') ? null : rollout.resolveSession(user.id, user.username);
      transaction(() => { run('INSERT INTO sessions(id,owner_id,name,created_ms,updated_ms,agent_variant,agent_hash,experiment_id,is_whitelist) VALUES(?,?,?,?,?,?,?,?,?)',
        id, user.id, name, Date.now(), Date.now(), resolved?.variant || null, resolved?.hash || null, resolved?.experimentId || null, resolved?.isWhitelist ? 1 : 0);
        platform.sessionFact(q('SELECT * FROM sessions WHERE id=?',id)); });
      return send(res, 201, { id, ...(resolved ? { variant: resolved.variant, experimentId: resolved.experimentId, isWhitelist: resolved.isWhitelist } : {}) });
    }
    if (route === 'GET /sessions') return send(res, 200, { sessions: all('SELECT * FROM sessions WHERE owner_id=? ORDER BY updated_ms DESC,rowid DESC', user.id).filter((session) => !url.searchParams.get('q') || session.name.includes(url.searchParams.get('q'))).map((session) => ({ id: session.id, name: session.name, updatedAt: session.updated_ms, replica_missing: false, agentVariant: session.agent_variant, agentHash: session.agent_hash, experimentId: session.experiment_id, isWhitelist: Boolean(session.is_whitelist) })) });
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
      if (variant) { if (!/^eval_trial_[a-f0-9]{32}$/.test(user.username)) fail(403, 'EVAL_CAPABILITY_REQUIRED'); if (!provider.availableVariants?.includes(variant)) fail(400, 'INVALID_VARIANT'); }
      const attachments = await captureAttachments(user.id, input.attachments);
      const requestHash = hash(json({ threadId: session.id, prompt, attachments, variant }));
      const duplicate = q('SELECT * FROM tasks WHERE owner_id=? AND id=?', user.id, id);
      if (duplicate) { const legacy = variant === null ? hash(json({ threadId: session.id, prompt, attachments })) : null; if (duplicate.request_hash !== requestHash && duplicate.request_hash !== legacy) fail(409, 'IDEMPOTENCY_CONFLICT'); return send(res, 200, { taskId: id, duplicate: true }); }
      releases.monitor();
      const halted = rollout.dispatchBlock(session);
      if (halted) return send(res, 409, halted);
      const binding = variant ? await platform.binding(user.id, variant) : session.agent_variant ? { variant: session.agent_variant, agentHash: session.agent_hash } : await platform.binding(user.id);
      if(platform.budget(user.id).exceeded)fail(429,'BUDGET_EXHAUSTED');
      transaction(() => {
        if (q("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('queued','running')").n >= 200 || q("SELECT COUNT(*) AS n FROM tasks WHERE session_id=? AND status IN ('queued','running')", session.id).n >= 100) fail(429, 'QUEUE_FULL');
        run('INSERT INTO tasks(owner_id,id,session_id,status,request_hash,prompt,attachments_json,storage_key,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?)', user.id, id, session.id, 'queued', requestHash, prompt, json(attachments), hash(`${user.id}:${id}`).slice(0, 24), Date.now(), Date.now());
        run('UPDATE tasks SET agent_variant=?,agent_hash=? WHERE owner_id=? AND id=?',binding.variant,binding.agentHash,user.id,id);
        run('UPDATE sessions SET updated_ms=? WHERE id=?', Date.now(), session.id);
        platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,id));
      });
      if (!user.username.startsWith('eval_trial_')) rollout.runShadow({ prompt, ownerId: user.id, taskId: id, attachments, activeOwners: active.size }).catch(() => {});
      emitState(session.id); queueMicrotask(pump);
      return send(res, 202, { taskId: id });
    }
    if (['POST /tasks/confirm', 'POST /tasks/revise', 'POST /tasks/cancel', 'POST /tasks/retry'].includes(route)) {
      const input = await body(req), task = ownedTask(user, input);
      if (route !== 'POST /tasks/cancel') {
        releases.monitor();
        const halted = rollout.dispatchBlock(task) || rollout.dispatchBlock(q('SELECT * FROM sessions WHERE id=?', task.session_id));
        if (halted) return send(res, 409, halted);
      }
      if (route === 'POST /tasks/cancel') {
        if (['completed', 'cancelled'].includes(task.status)) fail(409, 'TASK_NOT_CANCELLABLE');
        const wasActiveOrWaiting = ['queued', 'running', 'waiting'].includes(task.status);
        const lastTurn = q('SELECT trace_id FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', user.id, task.id, task.step_index);
        transaction(() => {
          run("UPDATE tasks SET status='cancelled',updated_ms=? WHERE owner_id=? AND id=?", Date.now(), user.id, task.id);
          platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,task.id));
          platform.event(user.id,task.id,'cancel',`${route}:${task.step_index}:${task.revise_count}`);
          if (wasActiveOrWaiting) {
            enqueueOrMergeTriage(db, { ownerId: user.id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, traceId: lastTurn?.trace_id || null, text: '', reasons: ['user_cancelled'], sourceBucket: 'anomaly_funnel' });
          }
        });
        const entry = active.get(user.id); if (entry?.taskId === task.id) entry.controller.abort();
      } else {
        if(task.status==='proposed') {
          if(route!=='POST /tasks/confirm')fail(409,'PROPOSAL_REQUIRES_CONFIRMATION');
          const proposal=parse(task.proposal_json);if(!allowedProposalWorkflows(task).has(proposal.workflow))fail(403,'PROPOSAL_PERMISSION_DENIED');
          if(platform.budget(user.id).exceeded)fail(429,'BUDGET_EXHAUSTED');
          transaction(() => { run("UPDATE tasks SET status='queued',updated_ms=? WHERE owner_id=? AND id=?",Date.now(),user.id,task.id); platform.audit(user.id,'proposal_confirmed',{taskId:task.id});platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,task.id)); });emitState(task.session_id);queueMicrotask(pump);return send(res,202,{taskId:task.id,accepted:true});
        }
        const retry = route === 'POST /tasks/retry';
        if (retry ? !['failed', 'unconfirmed'].includes(task.status) : task.status !== 'waiting') fail(409, 'TASK_NOT_WAITING');
        transaction(() => {
          if (route === 'POST /tasks/revise') {
            if (task.revise_count >= 10) fail(409, 'REVISE_LIMIT');
            const nextReviseCount = task.revise_count + 1;
            run("UPDATE tasks SET status='queued',revision=?,revise_count=revise_count+1,error_json=NULL,updated_ms=? WHERE owner_id=? AND id=?", string(input.text, 'text'), Date.now(), user.id, task.id);
            const reasons = detectImplicitSignals(null, { ...policy, reviseCount: nextReviseCount });
            if (reasons.length) {
              const lastTurn = q('SELECT trace_id FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', user.id, task.id, task.step_index);
              enqueueOrMergeTriage(db, { ownerId: user.id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, traceId: lastTurn?.trace_id || null, text: '', reasons, sourceBucket: 'anomaly_funnel' });
            }
          } else if (route === 'POST /tasks/confirm') {
            const steps = workflowStepsFor(task);
            if (task.step_index + 1 < steps.length) {
              run("UPDATE tasks SET status='queued',step_index=step_index+1,error_json=NULL,updated_ms=? WHERE owner_id=? AND id=?", Date.now(), user.id, task.id);
            } else {
              run("UPDATE tasks SET status='completed',error_json=NULL,updated_ms=? WHERE owner_id=? AND id=?", Date.now(), user.id, task.id);
              sampleCompletedTask(db, task, policy);
            }
          } else run("UPDATE tasks SET status='queued',error_json=NULL,updated_ms=? WHERE owner_id=? AND id=?", Date.now(), user.id, task.id);
          platform.taskFact(q('SELECT * FROM tasks WHERE owner_id=? AND id=?',user.id,task.id));
          platform.event(user.id,task.id,retry?'confirm':route.split('/').at(-1),`${route}:${task.step_index}:${task.revise_count}`);
        });
      }
      emitState(task.session_id); queueMicrotask(pump);
      return send(res, 202, { taskId: task.id, accepted: true });
    }
    if (route === 'PUT /workspace/files') {
      const relative = workspacePath(url.searchParams.get('path'));
      if (!/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/i.test(relative)) fail(400, 'UPLOAD_PATH_REJECTED');
      const bytes = await body(req, true);
      if (!bytes.length || bytes.includes(0)) fail(400, 'INVALID_TEXT_UPLOAD');
      try { new TextDecoder('utf8', { fatal: true }).decode(bytes); } catch { fail(400, 'INVALID_TEXT_UPLOAD'); }
      const destination = await safeFile(user.id, relative, { allowMissingLeaf: true });
      try { await writeFile(destination, bytes, { flag: 'wx', mode: 0o440 }); } catch (error) { if (error.code === 'EEXIST') fail(409, 'FILE_EXISTS'); throw error; }
      platform.queue(user.id,'recordWorkspaceFact',{path:relative,size:bytes.length,sha256:hash(bytes)});
      return send(res, 201, { path: relative, size: bytes.length, sha256: hash(bytes) });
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
        if (input.rating === 'down') enqueueOrMergeTriage(db, { ownerId: user.id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, traceId: lastTurn?.trace_id || null, text: platform.redactor.text(text), reasons: ['explicit_negative_feedback'], sourceBucket: 'anomaly_funnel' });
        platform.event(user.id,task.id,input.rating==='down'?'rating_down':'rating_up',`rating:${task.step_index}`);
        if(input.rating==='down' && lastTurn?.trace_id && platform.services.worker){
          const turn=q('SELECT * FROM turns WHERE trace_id=?',lastTurn.trace_id);
          platform.queue(user.id,'enqueueBadcase',{threadId:task.session_id,taskId:task.id,stepIndex:task.step_index,traceId:lastTurn.trace_id,queueId:platform.services.annotationQueueId || 'local-review',snapshot:platform.snapshot(turn)});
        }
      });
      return send(res, 200, { queued: input.rating === 'down' });
    }
    if (url.pathname.startsWith('/admin/ops/')) {
      requireAdmin(user);
      if (route === 'GET /admin/ops/overview') {
        return send(res, 200, { ...releases.overview(), ...operationsData(db, user, url.searchParams.get('run')), ...(studio ? {knowledge:true} : {}), mode: providerMode });
      }
      if (route === 'GET /admin/ops/comparisons') return send(res, 200, platform.redactor.object(comparisonIndex(db,user)));
      if (route === 'GET /admin/ops/traces') return send(res, 200, platform.redactor.object(traceIndex(db,user,url.searchParams.get('view')==='quality')));
      if (route === 'GET /admin/ops/trace') {
        const detail = operationTrace(db, platform, user, url.searchParams.get('id'),localStudio && studio.excerpt);
        if (!detail) fail(404, 'TRACE_NOT_FOUND');
        return send(res, 200, platform.redactor.object(detail));
      }
      if (route === 'POST /admin/ops/release') return send(res, 200, releases.change(user, await body(req)));
      if (route === 'POST /admin/ops/incident') return send(res, 200, releases.incident(user, await body(req)));
    }
    if (route === 'GET /admin/rollout') {
      requireAdmin(user);
      return send(res, 200, { ...rollout.policy(), gated: rollout.live, versions: rollout.versions(), guardrails: rollout.guardrailReport(), cohort: rollout.cohortSummary(), shadow: rollout.shadowSummary() });
    }
    if (route === 'POST /admin/rollout') {
      requireAdmin(user);
      const policy = releases.configure(user, await body(req));
      return send(res, 200, { ...policy, versions: rollout.versions() });
    }
    if (route === 'POST /admin/rollout/rollback') {
      requireAdmin(user);
      const started = process.hrtime.bigint();
      const result = releases.emergency(user);
      return send(res, 200, { ...result, elapsedMs: Number(process.hrtime.bigint() - started) / 1e6 });
    }
    if (route === 'GET /admin/ab-metrics') { requireAdmin(user); return send(res, 200, rollout.abMetrics()); }
    if (route === 'POST /admin/ab-metrics/simulate') { requireAdmin(user); return send(res, 200, rollout.simulate(await body(req))); }
    if (route === 'POST /admin/acquisition/revisions') {
      requireAdmin(user);
      const input = await body(req,false,MAX_IMPORT_BYTES);
      const result = transaction(() => {
        const receipt = importRevision(db,input,user.id);
        if (!receipt.duplicate) platform.audit(user.id,'acquisition_revision_received',{thread:receipt.thread,passed:receipt.passed});
        return receipt;
      });
      return send(res,result.duplicate ? 200 : 201,result);
    }
    if (route === 'POST /admin/acquisition/diagnostics') {
      requireAdmin(user);
      const input = await body(req,false,MAX_IMPORT_BYTES);
      const result = transaction(() => {
        const receipt = importDiagnostics(db,input,user.id,platform.redactor);
        if (receipt.added) platform.audit(user.id,'acquisition_diagnostics_received',receipt);
        return receipt;
      });
      return send(res,result.added ? 201 : 200,result);
    }
    if (route === 'POST /admin/acquisition/runs') {
      requireAdmin(user);
      const raw = await body(req,true,MAX_IMPORT_BYTES);
      const receipt = transaction(() => {
        const result = importAcquisition(db,raw,user.id,policy,platform.redactor,studio?.verifySearch);
        if (!result.duplicate) platform.audit(user.id,'acquisition_imported',{runId:result.runId,sha256:result.sha256});
        return result;
      });
      return send(res,receipt.duplicate ? 200 : 201,receipt);
    }
    if (route.startsWith('GET /admin/acquisition/runs/')) {
      requireAdmin(user);
      return send(res,200,acquisitionReceipt(db,url.pathname.slice('/admin/acquisition/runs/'.length),user.id));
    }
    if (route === 'GET /admin/queue') {
      requireAdmin(user);
      const items = all('SELECT * FROM triage ORDER BY created_ms,rowid').map(formatTriageItem);
      const project = rows => isBlindView(url) ? rows.map(blindQueueItem) : rows;
      if (url.searchParams.get('sort') === 'priority') {
        const rankedPending = rankUnlabelledQueue(items);
        const annotatedItems = items.filter((item) => ['annotated', 'reviewed'].includes(item.status));
        return send(res, 200, { items:project([...rankedPending, ...annotatedItems]) });
      }
      return send(res, 200, { items:project(items) });
    }
    if (route === 'GET /admin/dataset') {
      requireAdmin(user);
      const cases=all('SELECT case_json FROM cases ORDER BY rowid').map(row=>parse(row.case_json));
      if (isBlindView(url)) return send(res,200,{cases:[],total:cases.length});
      return send(res,200,{cases});
    }
    if (route === 'POST /admin/annotations') {
      requireAdmin(user);
      const input = await body(req), item = q('SELECT * FROM triage WHERE id=?', string(input.queueId, 'queueId', 128));
      if (!item) fail(404, 'QUEUE_ITEM_NOT_FOUND');
      if (input.verdict !== 0 && input.verdict !== 1) fail(400, 'BINARY_VERDICT_REQUIRED');
      const openNote = string(input.openNote, 'openNote', 4000), correctedOutput = string(input.correctedOutput, 'correctedOutput', 10000);
      const targetDataset=input.targetDataset === undefined ? 'regression' : input.targetDataset;
      if(!['regression','calibration'].includes(targetDataset))fail(400,'INVALID_DATASET_TARGET');
      const reviewMode=input.mode || 'convergent';
      if(!['blind','convergent'].includes(reviewMode) || (reviewMode==='blind' && input.primaryFailure) || (input.primaryFailure!==undefined && !/^F[1-5]$/.test(input.primaryFailure)))fail(400,'INVALID_REVIEW_MODE');
      if(input.mode==='convergent' && input.verdict===0 && !input.primaryFailure)fail(400,'PRIMARY_FAILURE_REQUIRED');
      if(input.secondaryTags!==undefined && (!Array.isArray(input.secondaryTags) || input.secondaryTags.length>10 || input.secondaryTags.some(tag=>typeof tag!=='string' || tag.length>80)))fail(400,'INVALID_SECONDARY_TAGS');
      if(input.addedNewCategory!==undefined && typeof input.addedNewCategory!=='boolean')fail(400,'INVALID_REQUEST','addedNewCategory must be boolean.');
      if(input.modifiedCategoryBoundary!==undefined && typeof input.modifiedCategoryBoundary!=='boolean')fail(400,'INVALID_REQUEST','modifiedCategoryBoundary must be boolean.');
      const addedNewCategory = input.addedNewCategory === true;
      const modifiedCategoryBoundary = input.modifiedCategoryBoundary === true;
      const defaultSkill = provider.catalogue?.variants?.[provider.catalogue.stable]?.skills?.[0]?.id || provider.requiredSkills?.[0];
      const assertionSpec = annotationSpec(input.assertionSpec, targetDataset, defaultSkill);
      let slices;
      try { slices = validateSliceMetadata(input); }
      catch { fail(400, 'EVAL_DATASET_SLICE_INVALID'); }
      const review={mode:reviewMode,primaryFailure:input.primaryFailure || null,secondaryTags:input.secondaryTags || [],targetDataset};
      const contentHash = hash(json({ verdict: input.verdict, openNote, correctedOutput, assertionSpec,...review, ...slices, addedNewCategory, modifiedCategoryBoundary }));
      const existing = q('SELECT * FROM cases WHERE queue_id=?', item.id);
      if (existing) { if (existing.content_hash !== contentHash) fail(409, 'ALREADY_ANNOTATED'); return send(res, 200, { case: parse(existing.case_json), duplicate: true }); }
      const task = q('SELECT * FROM tasks WHERE owner_id=? AND id=?', item.owner_id, item.task_id);
      const sourceTurn=q('SELECT * FROM turns WHERE trace_id=? AND owner_id=?',item.trace_id,item.owner_id) || q('SELECT * FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', item.owner_id, item.task_id, item.step_index);
      const sourceTurnResult = parse(sourceTurn?.result_json, {});
      const comparisonContext = item.source_bucket === 'comparison_review' ? getComparisonTriageContext(db, item) : null;
      const acquisition = acquisitionContext(db, item);
      const capturedInput = acquisition ? {text:acquisition.input,revision:'',attachments:[]} : sourceTurnResult.input || (task ? { text: task.prompt, revision: task.revision, attachments: parse(task.attachments_json, []) } : { text: comparisonContext?.prompt || comparisonContext?.caseTitle || item.task_id, revision: '', attachments: [] });
      const createdAt = Date.now();
      const reviewedCase = { id: `${targetDataset}-${randomUUID()}`, sourceQueueId: item.id, threadId: item.session_id, taskId: item.task_id, stepIndex: item.step_index,
        sourceBucket: item.source_bucket, ...(item.sampling_json ? { sampling: parse(item.sampling_json) } : {}),
        candidateOutput: acquisition?.output || sourceTurnResult.reply || sourceTurnResult.rejectedOutput || comparisonContext?.candidateOutput || comparisonContext?.baselineOutput || '',reviewReceipt:{source:'authenticated-annotation',reviewerId:user.id,reviewedAt:new Date(createdAt).toISOString()},verdict: input.verdict, openNote, correctedOutput, assertionSpec,...review, ...slices,
        ...(reviewMode === 'convergent' ? { addedNewCategory, modifiedCategoryBoundary } : {}),
        tddStatus: 'unverified', annotatorId:user.id, input: capturedInput, createdAt, evidence: acquisition?.source || (providerMode==='replay'?'authenticated-annotation-on-protocol-fixture':providerMode==='external'?'authenticated-annotation-on-external-agent':'authenticated-annotation-on-live-model'),
        ...(acquisition ? {acquisition:{runId:acquisition.runId,leadId:acquisition.leadId,traceId:item.trace_id}} : {}) };
      transaction(() => {
        run('INSERT INTO cases(id,queue_id,content_hash,case_json,tdd_status) VALUES(?,?,?,?,?)', reviewedCase.id, item.id, contentHash, json(reviewedCase), 'unverified');
        run("UPDATE triage SET status='annotated',updated_ms=? WHERE id=?", createdAt, item.id);
        if (item.source_bucket === 'comparison_review') {
          linkComparisonReviewCase(db, item.id, reviewedCase.id, createdAt);
        }
        if (reviewMode === 'convergent') {
          recordSaturationAudit(db, { caseId: reviewedCase.id, queueId: item.id, reviewerId: user.id, reviewMode, verdict: input.verdict, primaryFailure: input.primaryFailure || null, addedNewCategory, modifiedCategoryBoundary, now: createdAt });
        }
        platform.audit(user.id,'annotation_saved',{caseId:reviewedCase.id,...review,addedNewCategory,modifiedCategoryBoundary});
      });
      return send(res, 201, { case: reviewedCase });
    }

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
        platform.event(user.id,task.id,'artifact_adopted',`adopt:${input.path}`,distance.value===null?{}:{editDistance:distance.value});
        platform.audit(user.id,'artifact_adopted',{taskId:task.id,path:input.path,sha256:file.sha256,editDistance:distance.value});
        const adoptionReasons = detectImplicitSignals(null, { ...policy, editDistance: distance.value });
        if (adoptionReasons.length) {
          enqueueOrMergeTriage(db, { ownerId: user.id, taskId: task.id, sessionId: task.session_id, stepIndex: task.step_index, traceId: lastTurn?.trace_id || null, text: '', reasons: adoptionReasons, sourceBucket: 'anomaly_funnel' });
        }
      });
      return send(res,200,{adopted:true,sha256:file.sha256,editDistance:distance.value,editDistanceMethod:distance.method});
    }
    if(route.startsWith('GET /admin/queue/')){requireAdmin(user);const item=q('SELECT * FROM triage WHERE id=?',url.pathname.slice('/admin/queue/'.length));if(!item)fail(404,'QUEUE_ITEM_NOT_FOUND');
      const task=q('SELECT * FROM tasks WHERE owner_id=? AND id=?',item.owner_id,item.task_id);
      const turn=q('SELECT * FROM turns WHERE trace_id=? AND owner_id=?',item.trace_id,item.owner_id) || q('SELECT * FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', item.owner_id, item.task_id, item.step_index);
      const turnResult = parse(turn?.result_json, {});
      const acquisition = acquisitionContext(db,item);
      const detail = formatTriageItem(item);
      const respond = data => {
        if (isBlindView(url)) return send(res,200,{item:platform.redactor.object(blindMaterial({...detail,...data}))});
        const diagnostics = acquisition ? diagnosticEvidence(db,item.task_id) : undefined;
        const attribution = traceAttribution(detail,{acquisition,diagnostics,snapshot:data.snapshot});
        return send(res,200,{item:platform.redactor.object({...detail,...data,diagnostics,attribution})});
      };
      if (acquisition) return respond({input:{text:acquisition.input,revision:'',attachments:[]},
        output:acquisition.output,source:acquisition.source,snapshot:null,acquisition,agentStability:agentStability(db,item.task_id)});
      const adoption = turnResult.artifacts?.length && q(
        'SELECT distance AS editDistance,method AS editDistanceMethod FROM artifact_adoptions WHERE owner_id=? AND task_id=? AND path=?',
        item.owner_id, item.task_id, turnResult.artifacts[0].path);
      const comparisonContext = item.source_bucket === 'comparison_review' ? getComparisonTriageContext(db, item) : null;
      return respond({...(adoption ? { adoption } : {}),input:comparisonContext?{text:comparisonContext.prompt || comparisonContext.caseTitle || comparisonContext.caseId,revision:'',attachments:[]}:{text:turnResult.input?.text || task?.prompt,revision:turnResult.input?.revision ?? task?.revision,attachments:(turnResult.input?.attachments || []).map(({path,sha256})=>({path,sha256}))},output:comparisonContext?(comparisonContext.candidateOutput || comparisonContext.baselineOutput || ''):(turnResult.reply || turnResult.rejectedOutput || ''),snapshot:turn?platform.snapshot(turn):null,source:comparisonContext?(comparisonContext.candidateRun?.provenance || comparisonContext.baselineRun?.provenance || providerMode):providerMode,...(comparisonContext?{comparison:comparisonContext}:{})});
    }
    if (route === 'GET /admin/triage/summary') {
      requireAdmin(user);
      const rawMinBase = url.searchParams.get('minBase');
      const rawWindowSize = url.searchParams.get('windowSize');
      const opts = {};
      if (rawMinBase !== null) {
        const parsed = Number(rawMinBase);
        if (!Number.isSafeInteger(parsed) || parsed < 1) fail(400, 'INVALID_REQUEST', 'minBase must be a positive integer.');
        opts.minBase = parsed;
      }
      if (rawWindowSize !== null) {
        const parsed = Number(rawWindowSize);
        if (!Number.isSafeInteger(parsed) || parsed < 1) fail(400, 'INVALID_REQUEST', 'windowSize must be a positive integer.');
        opts.windowSize = parsed;
      }
      const summary = summarizeTriage(db, opts);
      const review = reviewProgress(db);
      const recentErrors = all('SELECT trace_id AS traceId,error_code AS code,created_ms AS at FROM known_l1_errors ORDER BY created_ms DESC,rowid DESC LIMIT 20');
      if (isBlindView(url)) {
        delete summary.queue.byReason;
        return send(res,200,{...summary,policy});
      }
      return send(res, 200, platform.redactor.object({ ...summary, policy, review, recentErrors }));
    }
    if (route === 'POST /admin/triage/sample-green') {
      requireAdmin(user);
      const input = await body(req, false, MAX_BODY, true);
      const count = input.count === undefined ? 5 : input.count;
      if (!Number.isSafeInteger(count) || count < 1 || count > MAX_GREEN_AUDIT_SAMPLE_COUNT) {
        fail(400, 'INVALID_REQUEST', `count must be an integer between 1 and ${MAX_GREEN_AUDIT_SAMPLE_COUNT}.`);
      }
      const seed = input.seed === undefined ? 0 : input.seed;
      const validSeed = (typeof seed === 'number' && Number.isSafeInteger(seed))
        || (typeof seed === 'string' && seed.trim().length > 0 && seed.length <= 128);
      if (!validSeed) fail(400, 'INVALID_REQUEST', 'seed must be a safe integer or nonempty string up to 128 characters.');
      const sampled = transaction(() => {
        const result = input.acquisitionRunId === undefined ? sampleGreenBaseline(db, { count, seed })
          : sampleAcquisition(db,string(input.acquisitionRunId,'acquisitionRunId',128),user.id,{count,seed});
        platform.audit(user.id, 'green_baseline_sampled', { count, seed: String(seed), sampledCount: result.sampledCount, alreadyQueuedCount: result.alreadyQueuedCount });
        return result;
      });
      return send(res, 200, sampled);
    }
    if (route === 'POST /admin/cases/verify-tdd') {
      requireAdmin(user);
      const input = await body(req);
      const caseId = string(input.caseId, 'caseId', 160);
      if (input.candidateOutput !== undefined && (typeof input.candidateOutput !== 'string' || Buffer.byteLength(input.candidateOutput) > MAX_BODY)) {
        fail(400, 'INVALID_REQUEST', 'candidateOutput must be a string within 256KiB.');
      }
      const row = q('SELECT * FROM cases WHERE id=?', caseId);
      if (!row) fail(404, 'CASE_NOT_FOUND');
      const caseRecord = parse(row.case_json);
      if (caseRecord.targetDataset === 'calibration' || caseRecord.assertionSpec?.layer !== 'L1') {
        fail(409, 'TDD_REQUIRES_REGRESSION_CASE');
      }
      const triageItem = q('SELECT * FROM triage WHERE id=?', row.queue_id);
      const sourceTurn = (triageItem?.trace_id && q('SELECT * FROM turns WHERE trace_id=? AND owner_id=?', triageItem.trace_id,triageItem.owner_id))
        || (triageItem && q('SELECT * FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1', triageItem.owner_id, triageItem.task_id, triageItem.step_index))
        || null;
      const turnResult = parse(sourceTurn?.result_json, {});
      const failedOutput = caseRecord.regressionOutput ?? (turnResult.reply || turnResult.rejectedOutput || caseRecord.candidateOutput || '');
      const failedTools = Array.isArray(turnResult.tools) && turnResult.tools.length
        ? turnResult.tools
        : (Array.isArray(turnResult.observedTools) ? turnResult.observedTools : []);
      const rawStatus = sourceTurn?.status || 'completed';
      const expectedStatus = caseRecord.assertionSpec?.expectedStatus || 'completed';
      const failedStatus = rawStatus === 'waiting' && expectedStatus === 'completed' ? 'completed' : rawStatus;
      const correctedOutput = input.candidateOutput !== undefined ? input.candidateOutput : caseRecord.correctedOutput;
      const receipt = verifyCaseRedGreen(caseRecord, {
        failedOutput,
        failedTools,
        failedStatus,
        correctedOutput,
        correctedTools: null,
        correctedStatus: expectedStatus,
        attachments: caseRecord.input?.attachments || [],
        prompt: caseRecord.input?.text || '',
      });
      const tddStatus = receipt.passed ? 'verified_red_green' : 'failed_tdd';
      const updatedCase = { ...caseRecord, tddStatus, tddVerifiedAt: new Date().toISOString() };
      transaction(() => {
        run('UPDATE cases SET tdd_status=?,case_json=? WHERE id=?', tddStatus, json(updatedCase), caseId);
        platform.audit(user.id, 'case_tdd_verified', { caseId, tddStatus, passed: receipt.passed, reasonCode: receipt.reasonCode });
      });
      return send(res, 200, { caseId, tddStatus, ...receipt });
    }
    if (route === 'POST /admin/dataset/export') {
      requireAdmin(user);
      const input = await body(req, false, MAX_BODY, true);
      const query = url.searchParams.getAll('target');
      if (query.length > 1 || (query.length && input.target !== undefined && input.target !== query[0])) fail(400, 'INVALID_EXPORT_TARGET');
      if (Object.keys(input).some(key => !['target', 'datasetVersion', 'ratios', 'minPerSplit', 'seed'].includes(key))) fail(400, 'INVALID_EXPORT_OPTIONS');
      const cases = all('SELECT case_json FROM cases ORDER BY rowid').map(row => parse(row.case_json));
      let exported;
      try {
        exported = exportDatasetTarget(cases, { ...input, target: query.length ? query[0] : input.target }, platform.redactor);
      } catch (error) {
        if (/^[A-Z][A-Z0-9_]{1,80}$/.test(error.code || '')) fail(error.status || 400, error.code);
        throw error;
      }
      platform.audit(user.id, 'dataset_exported', {
        target: exported.target ?? 'all', sampleCount: exported.manifest?.total ?? cases.length, sha256: exported.sha256,
        ...(exported.manifest ? { datasetVersion: exported.datasetVersion, manifestSha256: exported.manifest.sha256 } : {}),
      });
      return send(res, 200, exported);
    }
    if(route==='GET /admin/flywheel'){requireAdmin(user);return send(res,200,await platform.flywheel());}
    if(route==='GET /admin/evals'){requireAdmin(user);return send(res,200,evaluationJobs?.list() || {runs:[],capabilities:{L1:{available:false,reasonCodes:['EVALUATION_DRIVER_NOT_CONFIGURED']},security:{available:false,reasonCodes:['EVALUATION_DRIVER_NOT_CONFIGURED']},L2:{available:false,reasonCodes:['HUMAN_CALIBRATION_REQUIRED']},L3:{available:false,reasonCodes:['LIVE_BASELINE_REQUIRED']}},pareto:{available:false,reasonCodes:['LIVE_BASELINE_REQUIRED']}});}
    if(route==='POST /admin/evals'){requireAdmin(user);const input=await body(req);if(!evaluationJobs)fail(409,'EVALUATION_DRIVER_NOT_CONFIGURED');const result=await evaluationJobs.start(input.stage);platform.audit(user.id,'evaluation_started',{id:result.id,stage:input.stage});return send(res,202,{...result,run:result.run || result});}
    if (route === 'GET /admin/evals/runs') {
      requireAdmin(user);
      if (hasUnrevealedBlindVideoReview(db, user, authDigest)) fail(423, 'BLIND_REVIEW_ACTIVE');
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : 100;
      if (!Number.isSafeInteger(limit) || limit < 1) fail(400, 'INVALID_REQUEST', 'limit must be a positive integer.');
      return send(res, 200, listEvalRuns(db, {
        agentId: url.searchParams.get('agentId'),
        datasetSha256: url.searchParams.get('datasetSha256'),
        limit,
      }));
    }
    if (route === 'POST /admin/evals/runs/import') {
      requireAdmin(user);
      const input = await body(req, false, MAX_IMPORT_BYTES);
      if (input?.schemaVersion === 'real-video-run/v1') {
        return send(res, 201, await importVideo(input, user));
      }
      return send(res, 201, importEvalRuns(db, platform, user, input));
    }
    if (route === 'POST /admin/evals/video-runs/import') {
      requireAdmin(user);
      const input = await body(req, false, MAX_IMPORT_BYTES);
      return send(res, 201, await importVideo(input, user));
    }
    if (route === 'GET /admin/evals/compare') {
      requireAdmin(user);
      if (hasUnrevealedBlindVideoReview(db, user, authDigest)) fail(423, 'BLIND_REVIEW_ACTIVE');
      return send(res, 200, compareRuns(db, {
        baselineRunId: url.searchParams.get('baselineRunId'),
        candidateRunId: url.searchParams.get('candidateRunId'),
        bucket: url.searchParams.get('bucket'),
        role: url.searchParams.get('role'),
      }));
    }
    if (route === 'GET /admin/evals/compare/case') {
      requireAdmin(user);
      if (hasUnrevealedBlindVideoReview(db, user, authDigest)) fail(423, 'BLIND_REVIEW_ACTIVE');
      return send(res, 200, getComparisonCaseDetail(db, {
        baselineRunId: url.searchParams.get('baselineRunId'),
        candidateRunId: url.searchParams.get('candidateRunId'),
        caseId: url.searchParams.get('caseId'),
        reviewerId: user.id,
      }));
    }
    if (route === 'POST /admin/evals/compare/video-score') {
      requireAdmin(user);
      if (hasUnrevealedBlindVideoReview(db, user, authDigest)) fail(423, 'BLIND_REVIEW_ACTIVE');
      return send(res, 200, { score: saveComparisonVideoScore(db, user, await body(req)) });
    }
    if (route === 'POST /admin/evals/compare/blind/start') {
      requireAdmin(user);
      const reviewId = startBlindVideoReview(db, user, authDigest, await body(req));
      res.setHeader('cache-control', 'no-store');
      return send(res, 201, { reviewId });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/admin/evals/compare/blind/')) {
      requireAdmin(user);
      const reviewId = url.pathname.slice('/admin/evals/compare/blind/'.length);
      res.setHeader('cache-control', 'no-store');
      return send(res, 200, getBlindVideoReview(db, user, authDigest, reviewId,
        (sha256) => issueVideoGrant(user, authDigest, sha256)));
    }
    if (route === 'POST /admin/evals/compare/blind/score') {
      requireAdmin(user);
      res.setHeader('cache-control', 'no-store');
      return send(res, 200, saveBlindVideoScore(db, user, authDigest, await body(req)));
    }
    if (route === 'POST /admin/evals/compare/blind/reveal') {
      requireAdmin(user);
      res.setHeader('cache-control', 'no-store');
      return send(res, 200, revealBlindVideoReview(db, user, authDigest, (await body(req))?.reviewId));
    }
    if (route === 'POST /admin/evals/compare/review') {
      requireAdmin(user);
      if (hasUnrevealedBlindVideoReview(db, user, authDigest)) fail(423, 'BLIND_REVIEW_ACTIVE');
      const input = await body(req);
      const saved = saveComparisonReview(db, platform, user, input);
      const { created, ...payload } = saved;
      return send(res, created ? 201 : 200, payload);
    }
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
      if(tool==='list_files'){const relative=workspacePath(args.path || '',true),directory=await safeFile(user.id,relative,{allowRoot:true});if(!(await lstat(directory)).isDirectory())fail(400,'NOT_A_DIRECTORY');return {entries:(await readdir(directory,{withFileTypes:true})).filter(item=>!item.isSymbolicLink() && (relative || ROOTS.has(item.name))).slice(0,200).map(item=>({name:item.name,type:item.isDirectory()?'directory':'file'}))};}
      fail(403,'PARENT_TOOL_UNAVAILABLE');},
    async proposeTask(context,input){if(closing || context.signal?.aborted)fail(409,'TASK_CANCELLED');const user=q('SELECT * FROM users WHERE id=?',context.ownerId);if(!user)fail(403,'PROPOSAL_PERMISSION_DENIED');const source=ownedTask(user,{threadId:context.threadId,taskId:context.taskId});return proposeFor(user,source,input,{fromModel:true,signal:context.signal});},
    async listen(port = 0, host = '127.0.0.1') {
      if (studio && !['127.0.0.1','localhost','::1'].includes(host)) throw new Error('TCM_LOCAL_ONLY');
      if (closing || server.listening) throw new Error('Application is closed or already listening');
      await platform.ready();
      await reconcileRealVideoMedia(db, dataDir);
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
      const address = server.address(); appBaseUrl = `http://${host.includes(':') ? `[${host}]` : host}:${address.port}`;
      checkSafety();
      watchdog = setInterval(checkSafety, 60000);
      watchdog.unref();
      maintenance = setInterval(() => {
        try { core.maintain(); } catch (error) { console.error('Retention failed', safeCode(error)); }
      }, 300000);
      maintenance.unref();
      queueMicrotask(pump); return appBaseUrl;
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      clearInterval(watchdog);
      clearInterval(maintenance);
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
          const cleanup = await Promise.allSettled([() => studio?.close(), () => rollout.close(), () => evaluationJobs?.close?.(), () => platform.close()].map(close => Promise.resolve().then(close)));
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
    if (cleanup.length) {
      void Promise.allSettled(cleanup.map(close => Promise.resolve().then(close))).finally(() => { try { db?.close(); } catch {} finally { lock.release(); } });
    } else { try { db?.close(); } catch {} finally { lock.release(); } }
    throw error;
  }
}
