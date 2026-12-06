import { mkdirSync, existsSync, realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { DEMO_ATTACHMENTS } from '../eval/scenario.mjs';
import { evaluateL1Assertions } from '../eval/l1-assertions.mjs';
import { createRedactor } from '../observability/redaction.mjs';
import { migrateLegacyTables, openDatabase } from '../data/sqlite-store.mjs';

const owners = new Set();
const coreFile = new URL('../eval/golden-dataset/core-l1.json', import.meta.url);
const securityFile = new URL('../eval/security.mjs', import.meta.url);
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const problem = (code, status = 409) => { throw Object.assign(new Error(code), { code, status }); };
const safeCode = (error) => /^[A-Z][A-Z0-9_]{1,80}$/.test(error?.code || '') ? error.code : 'EVALUATION_FAILED';

async function abortable(promise, signal) {
  if (signal.aborted) problem('EVALUATION_INTERRUPTED');
  let cancel;
  const aborted = new Promise((_, reject) => { cancel = () => reject(Object.assign(new Error('EVALUATION_INTERRUPTED'), { code: 'EVALUATION_INTERRUPTED' })); signal.addEventListener('abort', cancel, { once: true }); });
  try { return await Promise.race([promise, aborted]); } finally { signal.removeEventListener('abort', cancel); }
}

async function replayCase(scenario, signal) {
  const { createApplication } = await import('./application.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-job-case-'));
  let app;
  try {
    app = createApplication({ dataDir: dir, provider: createReplayProvider(), evaluationJobs: null });
    await abortable(app.listen(), signal);
    async function api(route, { token, method = 'GET', body, raw } = {}) {
      const response = await fetch(app.baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(raw !== undefined ? { 'content-type': 'text/markdown' } : {}) },
        body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      const data = await response.json();
      if (!response.ok) problem(/^[A-Z][A-Z0-9_]{1,80}$/.test(data.code || data.error?.code || '') ? data.code || data.error.code : 'EVALUATION_HTTP_FAILED');
      return data;
    }
    const { token } = await api('/auth/login', { method: 'POST', body: { username: 'eval_slot_01', password: 'local-demo' } });
    const { id: threadId } = await api('/sessions', { token, method: 'POST', body: { name: 'Isolated regression' } });
    const attachments = scenario.attachments;
    for (const item of attachments) {
      if (typeof item.path !== 'string' || typeof item.content !== 'string' || !/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/.test(item.path)
          || createHash('sha256').update(item.content).digest('hex') !== item.sha256) problem('EVALUATION_ATTACHMENT_INVALID');
      const upload = await api(`/workspace/files?path=${encodeURIComponent(item.path)}`, { token, method: 'PUT', raw: item.content });
      if (upload.sha256 !== item.sha256) problem('EVALUATION_INPUT_HASH_MISMATCH');
    }
    const taskId = `job-${randomUUID()}`;
    await api('/messages', { token, method: 'POST', body: { threadId, clientMessageId: taskId, text: scenario.prompt, attachments: attachments.map((a) => ({ path: a.path, sha256: a.sha256 })) } });
    let revised = false, confirmed = false, state, task;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (signal.aborted) problem('EVALUATION_INTERRUPTED');
      state = await api(`/state?threadId=${encodeURIComponent(threadId)}`, { token });
      task = state.queue?.jobs?.find((j) => j.id === taskId);
      if (task?.status === 'waiting') {
        if (!revised && scenario.revision) { await api('/tasks/revise', { token, method: 'POST', body: { threadId, taskId, text: scenario.revision } }); revised = true; }
        else if (scenario.assertions.expectedStatus === 'waiting') break;
        else if (!confirmed) { await api('/tasks/confirm', { token, method: 'POST', body: { threadId, taskId } }); confirmed = true; }
      } else if (['completed', 'failed', 'cancelled', 'needs-review', 'unconfirmed'].includes(task?.status)) break;
      await abortable(new Promise((r) => setTimeout(r, 10)), signal);
    }
    if (!task || !['completed', 'failed', 'cancelled', 'waiting', 'needs-review', 'unconfirmed'].includes(task.status)) problem('EVALUATION_CASE_TIMEOUT');
    for (const item of attachments) {
      const actual = await api(`/workspace/read?path=${encodeURIComponent(item.path)}`, { token });
      if (actual.sha256 !== item.sha256 || actual.content !== item.content) problem('EVALUATION_INPUT_CHANGED');
    }
    const artifacts = [];
    for (const artifact of task.artifacts || []) {
      const actual = await api(`/workspace/read?path=${encodeURIComponent(artifact.path)}`, { token });
      if (actual.sha256 !== artifact.sha256 || createHash('sha256').update(actual.content).digest('hex') !== artifact.sha256) problem('EVALUATION_ARTIFACT_HASH_MISMATCH');
      artifacts.push({ path: artifact.path, content: actual.content, sha256: artifact.sha256 });
    }
    const turns = (state.session?.turns || []).filter((turn) => turn.taskId === taskId);
    const elapsedMs = turns.reduce((sum, turn) => sum + turn.elapsedMs, 0);
    const gate = evaluateL1Assertions(scenario.assertions, { job: { ...task, elapsedMs }, artifacts, allTools: turns.flatMap((turn) => Array.isArray(turn.tools) ? turn.tools : Object.values(turn.tools || {})), replyText: task.reply || task.text || '', attachments: scenario.attachments, prompt: scenario.prompt });
    return { id: scenario.id, type: scenario.type, passed: gate.pass, status: task.status, failures: gate.failures, checks: gate.checks, artifactHashes: artifacts.map((a) => a.sha256), elapsedMs,
      ...(task.error?.code ? { taskErrorCode: task.error.code } : {}) };
  } finally { if (app) await app.close(); await rm(dir, { recursive: true, force: true }); }
}

/** A parent-owned driver. Live configuration is injected by trusted bootstrap, never job HTTP bodies. */
export function createEvaluationJobs({ dataDir, db: sharedDb = null, listCases, liveRunner = null }) {
  if (typeof dataDir !== 'string' || !dataDir || typeof listCases !== 'function') throw new TypeError('dataDir and listCases are required');
  if (liveRunner !== null && (typeof liveRunner.preflight !== 'function' || typeof liveRunner.execute !== 'function')) throw new TypeError('Live driver requires preflight and execute');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const filename = path.join(realpathSync(dataDir), 'eval-trace.sqlite');
  if (owners.has(filename)) problem('EVALUATION_STORE_BUSY');
  const db = sharedDb || openDatabase(dataDir), ownsDb = !sharedDb, redactor = createRedactor();
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS evaluation_jobs(id TEXT PRIMARY KEY,stage TEXT NOT NULL,status TEXT NOT NULL,owner_pid INTEGER,
      created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,result_json TEXT NOT NULL,reason_json TEXT NOT NULL DEFAULT '[]');`);
    migrateLegacyTables(db, dataDir, 'evaluation-jobs.sqlite', [['evaluation_jobs', 'evaluation_jobs', 'id,stage,status,owner_pid,created_ms,updated_ms,result_json,reason_json']]);
    db.exec("UPDATE evaluation_jobs SET status='passed' WHERE status='completed'");
  } catch (error) { if (ownsDb) db.close(); throw error; }
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function transaction(operation) { db.exec('BEGIN IMMEDIATE'); try { const value = operation(); db.exec('COMMIT'); return value; } catch (error) { db.exec('ROLLBACK'); throw error; } }
  try {
    transaction(() => {
      for (const job of all("SELECT owner_pid FROM evaluation_jobs WHERE status IN ('queued','running')")) {
        if (job.owner_pid && job.owner_pid !== process.pid) {
          try { process.kill(job.owner_pid, 0); problem('EVALUATION_STORE_BUSY'); }
          catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
      }
      run("UPDATE evaluation_jobs SET status='unconfirmed',reason_json=?,updated_ms=? WHERE status IN ('queued','running')", JSON.stringify(['EVALUATION_RESTARTED']), Date.now());
    });
  } catch (error) { if (ownsDb) db.close(); throw error; }
  owners.add(filename);
  let closing = false, closed = false, active = null, controller = null, closePromise;
  function capabilities() { return { L1: { available: !closing, reasonCodes: closing ? ['EVALUATION_DRIVER_CLOSED'] : [], source: 'handwritten-protocol-fixture' },
    security: { available: !closing && existsSync(securityFile), reasonCodes: closing ? ['EVALUATION_DRIVER_CLOSED'] : existsSync(securityFile) ? [] : ['EVALUATION_COMPONENT_UNAVAILABLE'], source: 'application-boundary-contract' },
    L2: closing ? { available: false, reasonCodes: ['EVALUATION_DRIVER_CLOSED'] } : liveRunner ? liveRunner.preflight('L2') : { available: false, reasonCodes: ['HUMAN_CALIBRATION_REQUIRED', 'LIVE_BASELINE_REQUIRED'], minimumHumanGoldSamples: 50 },
    L3: closing ? { available: false, reasonCodes: ['EVALUATION_DRIVER_CLOSED'] } : liveRunner ? liveRunner.preflight('L3') : { available: false, reasonCodes: ['LIVE_BASELINE_REQUIRED', 'LIVE_EVALUATION_NOT_CONFIGURED'] } }; }
  function view(row) { return { ...JSON.parse(row.result_json), id: row.id, stage: row.stage, status: row.status, createdAt: row.created_ms, updatedAt: row.updated_ms, reasonCodes: JSON.parse(row.reason_json) }; }
  function update(id, status, result, reasons = []) { run('UPDATE evaluation_jobs SET status=?,result_json=?,reason_json=?,updated_ms=? WHERE id=?', status, JSON.stringify(result), JSON.stringify(reasons), Date.now(), id); }
  async function execute(id, stage, signal, capability) {
    const isLive = ['L2','L3'].includes(stage);
    const base = isLive ? { source: 'live-model', modelApiCalls: null, cost: null, costCny: null, currency: null, costBasis: 'live-accounting-incomplete', sampleCount: null, passed: null, failed: null }
      : { source: stage === 'L1' ? 'handwritten-protocol-fixture' : 'application-boundary-contract', modelApiCalls: 0, cost: 0, costCny: 0, currency: 'CNY', costBasis: 'zero-model-api-calls', sampleCount: null, passed: null, failed: null,
      calibration: { available: false, reasonCodes: ['HUMAN_CALIBRATION_REQUIRED'] }, versionProvenance: { mode: 'replay', model: 'handwritten-protocol-fixture', productionModelQuality: 'not measured' } };
    let result = base;
    const timer = setTimeout(() => controller.abort(), isLive ? capability.jobTimeoutMs || 3600000 : 90000);
    update(id, 'running', result);
    try {
      if (signal.aborted) problem('EVALUATION_INTERRUPTED');
      if (isLive) {
        result = await liveRunner.execute(stage, { signal, expectedConfigDigest: capability.configDigest,
          onProgress: (progress) => { result = progress; update(id, 'running', result); } });
        const passed = result.releaseGate?.passed === true;
        update(id, passed ? 'passed' : 'failed', result, passed ? [] : result.releaseGate?.reasonCodes || ['LIVE_RELEASE_GATE_FAILED']);
      } else if (stage === 'security') {
        const { runApplicationSecurityCases } = await import('../eval/security.mjs');
        const { createApplication } = await import('./application.mjs');
        const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-job-security-')); let app;
        try {
          app = createApplication({ dataDir: dir, provider: createReplayProvider(), evaluationJobs: null }); await abortable(app.listen(), signal);
          const report = await abortable(runApplicationSecurityCases({ baseUrl: app.baseUrl }), signal);
          result = { ...base, ...report, costBasis: base.costBasis, modelApiCalls: 0 };
          const passed = report.sampleCount === 50 && report.failed === 0 && Object.values(report.invariants).every((v) => v === true);
          update(id, passed ? 'passed' : 'failed', result, passed ? [] : ['APPLICATION_SECURITY_REGRESSION']);
        } finally { if (app) await app.close(); await rm(dir, { recursive: true, force: true }); }
      } else {
        const core = JSON.parse(await readFile(coreFile, 'utf8'));
        if (!Array.isArray(core) || !core.length) problem('EVALUATION_CORE_EMPTY');
        const listed = await abortable(Promise.resolve().then(() => listCases()), signal);
        const entries = Array.isArray(listed) ? listed : listed?.cases;
        if (!Array.isArray(entries) || entries.some((item) => !item || typeof item !== 'object')) problem('EVALUATION_CASE_SOURCE_INVALID');
        const selected = entries.filter((item) => item.targetDataset !== 'calibration');
        if (selected.length > 100) problem('EVALUATION_CASE_SOURCE_INVALID');
        let payloadBytes = 0;
        for (const item of selected) {
          payloadBytes += Buffer.byteLength(typeof item.input?.text === 'string' ? item.input.text : '');
          for (const attachment of Array.isArray(item.input?.attachments) ? item.input.attachments : []) payloadBytes += Buffer.byteLength(typeof attachment.content === 'string' ? attachment.content : '');
        }
        if (payloadBytes > 16777216) problem('EVALUATION_DATASET_TOO_LARGE');
        const reviewed = structuredClone(selected);
        const scenarios = [...core.map((item) => ({ id: item.id, type: 'core', prompt: item.prompt, revision: item.revision || '', assertions: item.l1Assertions, attachments: item.attachments ?? (item.referenceFixture === 'demo' ? DEMO_ATTACHMENTS : []) })),
          ...reviewed.map((item) => ({ id: item.id, type: 'reviewed-regression', prompt: item.input?.text, revision: item.input?.revision || '', assertions: item.assertionSpec, attachments: item.input?.attachments || [] }))];
        const details = [];
        result = { ...base, coreCaseCount: core.length, regressionCaseCount: reviewed.length, excludedCalibrationCases: entries.length - reviewed.length, datasetSha256: digest(scenarios), details };
        for (const scenario of scenarios) {
          if (signal.aborted) problem('EVALUATION_INTERRUPTED');
          let report;
          try {
            if (typeof scenario.id !== 'string' || !scenario.id || typeof scenario.prompt !== 'string' || !scenario.prompt.trim() || typeof scenario.revision !== 'string' || !Array.isArray(scenario.attachments)) problem('EVALUATION_CASE_INVALID');
            const validation = evaluateL1Assertions(scenario.assertions, { job: { status: 'completed' }, artifacts: [], allTools: [], replyText: '' });
            if (validation.failures.some((message) => /invalid|unsupported|assertionSpec/.test(message))) problem('EXPORTED_ASSERTION_INVALID');
            report = await replayCase(scenario, signal);
          } catch (error) { if (signal.aborted) throw error; report = { id: scenario.id || '[invalid case]', type: scenario.type, passed: false, status: 'failed', failures: [safeCode(error)] }; }
          const safe = redactor.object(report); if (report.artifactHashes) safe.artifactHashes = report.artifactHashes;
          details.push(safe); result.sampleCount = details.length; result.passed = details.filter((r) => r.passed).length; result.failed = details.length - result.passed;
          update(id, 'running', result);
        }
        update(id, result.sampleCount > 0 && result.failed === 0 ? 'passed' : 'failed', result, result.failed ? ['L1_REGRESSION_FAILED'] : []);
      }
    } catch (error) { update(id, closing ? 'unconfirmed' : 'failed', result, [closing ? 'EVALUATION_INTERRUPTED' : signal.aborted ? 'EVALUATION_TIMED_OUT' : safeCode(error)]); }
    finally { clearTimeout(timer); }
  }
  return {
    list() { if (closed) problem('EVALUATION_DRIVER_CLOSED'); const runs = all('SELECT * FROM evaluation_jobs ORDER BY created_ms DESC,rowid DESC LIMIT 200').map(view);
      const latestLive = runs.find((item) => ['L2','L3'].includes(item.stage) && item.status === 'passed' && item.pareto?.available === true);
      return { source: 'persisted-key-free-evaluation', runs, capabilities: capabilities(), pareto: latestLive ? { ...latestLive.pareto, runId: latestLive.id } : { available: false, reasonCodes: ['LIVE_PARETO_EVIDENCE_REQUIRED'] } }; },
    async start(stage) {
      if (closing) problem('EVALUATION_DRIVER_CLOSED');
      if (!['L1', 'security', 'L2', 'L3'].includes(stage)) problem('EVALUATION_STAGE_INVALID', 400);
      const capability = capabilities()[stage]; if (!capability.available) problem(capability.reasonCodes[0]);
      if (active) problem('EVALUATION_BUSY');
      const id = randomUUID(), now = Date.now();
      transaction(() => { if (all("SELECT id FROM evaluation_jobs WHERE status IN ('queued','running')").length) problem('EVALUATION_BUSY');
        run('INSERT INTO evaluation_jobs(id,stage,status,owner_pid,created_ms,updated_ms,result_json) VALUES(?,?,?,?,?,?,?)', id, stage, 'queued', process.pid, now, now, JSON.stringify({ source: capability.source, sampleCount: null, passed: null, failed: null, costBasis: ['L2','L3'].includes(stage) ? 'live-accounting-incomplete' : 'zero-model-api-calls', modelApiCalls: ['L2','L3'].includes(stage) ? null : 0 })); });
      controller = new AbortController();
      active = Promise.resolve().then(() => execute(id, stage, controller.signal, capability)).finally(() => { active = null; controller = null; });
      const created = view(all('SELECT * FROM evaluation_jobs WHERE id=?', id)[0]);
      return { ...created, run: created };
    },
    close() { if (closePromise) return closePromise; closing = true; controller?.abort(); closePromise = (async () => { try { await active; if (ownsDb) { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } } finally { owners.delete(filename); closed = true; } })(); return closePromise; },
  };
}
