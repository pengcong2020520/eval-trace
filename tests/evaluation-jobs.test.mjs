import { bundledReplayProfile } from '../app/eval/replay-profile.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import { createEvaluationJobs } from '../app/server/evaluation-jobs.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { DEMO_PROMPT } from '../app/eval/scenario.mjs';

const coreCount = JSON.parse(await readFile(new URL('../app/eval/golden-dataset/core-l1.json', import.meta.url), 'utf8')).length;

test('legacy evaluation history moves into eval-trace.sqlite before a new job starts', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evaluation-jobs-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacyPath = path.join(dir, 'evaluation-jobs.sqlite'), old = new DatabaseSync(legacyPath);
  old.exec("CREATE TABLE evaluation_jobs(id TEXT PRIMARY KEY,stage TEXT NOT NULL,status TEXT NOT NULL,owner_pid INTEGER,created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,result_json TEXT NOT NULL,reason_json TEXT NOT NULL DEFAULT '[]')");
  old.prepare('INSERT INTO evaluation_jobs VALUES(?,?,?,?,?,?,?,?)').run('historic-run', 'L1', 'passed', null, 100, 101, JSON.stringify({ sampleCount: 6, passed: 6, failed: 0 }), '[]');
  old.close();
  const jobs = createEvaluationJobs({ replayProfile: bundledReplayProfile(), dataDir: dir, listCases: () => [] });
  t.after(() => jobs.close());
  assert.equal(existsSync(legacyPath), false);
  assert.ok(existsSync(path.join(dir, 'eval-trace.sqlite')));
  assert.equal(jobs.list().runs[0].id, 'historic-run');
  assert.equal(jobs.list().runs[0].sampleCount, 6);
});

async function finished(jobs, id) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const run = jobs.list().runs.find((item) => item.id === id);
    if (!['running', 'queued'].includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('evaluation did not settle');
}

test('L1 evaluates actual exported assertions and a changed assertion turns the run red', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evaluation-jobs-test-'));
  const app = createApplication({ dataDir: path.join(dir, 'primary'), provider: createReplayProvider() }); await app.listen();
  let savedCases = [];
  const jobs = createEvaluationJobs({ replayProfile: bundledReplayProfile(), dataDir: path.join(dir, 'jobs'), listCases: () => savedCases });
  t.after(async () => { await jobs.close(); await app.close(); await rm(dir, { recursive: true, force: true }); });
  async function api(route, { token, method = 'GET', body } = {}) {
    const res = await fetch(app.baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = await res.json(); assert.ok(res.ok, `${route}: ${res.status} ${data.code || data.error?.code || ''}`); return data;
  }
  const { token } = await api('/auth/login', { method: 'POST', body: { username: 'alice', password: 'local-demo' } });
  const { id: threadId } = await api('/sessions', { token, method: 'POST', body: {} });
  await api('/messages', { token, method: 'POST', body: { threadId, clientMessageId: 'exported-case', text: DEMO_PROMPT } });
  let task;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    task = (await api(`/state?threadId=${threadId}`, { token })).queue.jobs.find((item) => item.id === 'exported-case');
    if (task?.status === 'waiting') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(task.status, 'waiting');
  await api('/tasks/feedback', { token, method: 'POST', body: { threadId, taskId: 'exported-case', rating: 'down' } });
  const admin = await api('/auth/login', { method: 'POST', body: { username: 'admin', password: 'local-demo' } });
  const { items } = await api('/admin/queue', { token: admin.token });
  const annotated = await api('/admin/annotations', { token: admin.token, method: 'POST', body: { queueId: items[0].id, verdict: 0, mode: 'blind', openNote: 'Protocol fixture review', correctedOutput: 'One permitted solution keeps 500 and SHA-256.', assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer', mustInclude: ['500', 'SHA-256'] } } });
  savedCases = [annotated.case];
  const started = await jobs.start('L1'); const green = await finished(jobs, started.id);
  assert.equal(green.status, 'passed', JSON.stringify(green));
  assert.equal(green.sampleCount, coreCount + 1); assert.equal(green.coreCaseCount, coreCount); assert.equal(green.regressionCaseCount, 1); assert.equal(green.passed, coreCount + 1); assert.equal(green.failed, 0);
  assert.equal(green.modelApiCalls, 0); assert.equal(green.source, 'handwritten-protocol-fixture');
  assert.ok(green.details.some((item) => item.id === annotated.case.id && item.passed));
  savedCases = [{ ...annotated.case, assertionSpec: { ...annotated.case.assertionSpec, mustInclude: ['missing-contract-value'] } }];
  const red = await finished(jobs, (await jobs.start('L1')).id);
  assert.equal(red.status, 'failed'); assert.equal(red.sampleCount, coreCount + 1); assert.equal(red.passed, coreCount); assert.equal(red.failed, 1);
  assert.ok(red.details.at(-1).failures.some((message) => message.includes('missing-contract-value')));
});

test('live stages fail before model execution, and active jobs cannot overlap', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evaluation-jobs-serial-'));
  let release;
  const cases = new Promise((resolve) => { release = resolve; });
  const jobs = createEvaluationJobs({ replayProfile: bundledReplayProfile(), dataDir: dir, listCases: () => cases });
  t.after(async () => { await jobs.close(); await rm(dir, { recursive: true, force: true }); });
  await assert.rejects(jobs.start('L2'), { code: 'HUMAN_CALIBRATION_REQUIRED', status: 409 });
  await assert.rejects(jobs.start('L3'), { code: 'LIVE_BASELINE_REQUIRED', status: 409 });
  assert.equal(jobs.list().runs.length, 0);
  const first = await jobs.start('L1'); await assert.rejects(jobs.start('L1'), { code: 'EVALUATION_BUSY', status: 409 });
  release([]); const result = await finished(jobs, first.id); assert.equal(result.status, 'passed'); assert.equal(result.sampleCount, coreCount);
});

test('admin evaluation endpoint returns the canonical Pareto candidate contract', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evaluation-jobs-pareto-'));
  const candidates = [
    { id: 'stable', accuracy: .91, coverage: .8, p95LatencyMs: 100, costPerValid: .02, currency: 'CNY' },
    { id: 'candidate', accuracy: .89, coverage: .9, p95LatencyMs: 80, costPerValid: .015, currency: 'CNY' },
  ];
  const liveRunner = {
    preflight: () => ({ available: true, source: 'live-model', reasonCodes: [], configDigest: 'synthetic-pareto-digest' }),
    async execute(stage, { onProgress }) {
      assert.equal(stage, 'L2');
      const result = { source: 'live-model', sampleCount: 2, passed: 2, failed: 0, modelApiCalls: null,
        qualityGate: { passed: true, reasonCodes: [] }, releaseGate: { passed: true, reasonCodes: [] },
        pareto: { available: true, source: 'live-model', candidates, reasonCodes: [] } };
      if (onProgress) onProgress(result);
      return result;
    },
  };
  const jobs = createEvaluationJobs({ replayProfile: bundledReplayProfile(), dataDir: path.join(dir, 'jobs'), listCases: () => [], liveRunner });
  const app = createApplication({ dataDir: path.join(dir, 'primary'), provider: createReplayProvider(), evaluationJobs: jobs });
  await app.listen();
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  async function api(route, { token, method = 'GET', body } = {}) {
    const res = await fetch(app.baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = await res.json(); assert.ok(res.ok, `${route}: ${res.status} ${data.code || data.error?.code || ''}`); return data;
  }
  const { token } = await api('/auth/login', { method: 'POST', body: { username: 'admin', password: 'local-demo' } });
  const started = await api('/admin/evals', { token, method: 'POST', body: { stage: 'L2' } });
  let run;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    run = (await api('/admin/evals', { token })).runs.find((item) => item.id === started.run.id);
    if (run?.status === 'passed') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(run.status, 'passed');
  assert.equal(run.pareto.available, true);
  assert.deepEqual(run.pareto.candidates, candidates);
  assert.equal('points' in run.pareto, false);
  const listing = await api('/admin/evals', { token });
  assert.equal(listing.pareto.available, true);
  assert.equal(listing.pareto.runId, run.id);
  assert.equal(listing.pareto.source, 'live-model');
  assert.deepEqual(listing.pareto.candidates, candidates);
});

test('closing an interrupted job persists unconfirmed and restart does not rerun it', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evaluation-jobs-restart-'));
  try {
    const jobs = createEvaluationJobs({ replayProfile: bundledReplayProfile(), dataDir: dir, listCases: () => new Promise(() => {}) });
    const created = await jobs.start('L1'); await jobs.close();
    let callbacks = 0;
    const restarted = createEvaluationJobs({ replayProfile: bundledReplayProfile(), dataDir: dir, listCases: () => { callbacks++; return []; } });
    assert.equal(restarted.list().runs.find((run) => run.id === created.id).status, 'unconfirmed');
    assert.equal(callbacks, 0);
    await restarted.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('security job executes fifty real denials rather than publishing a canned result', async (t) => {
  assert.ok(existsSync(new URL('../app/eval/security.mjs', import.meta.url)), 'evaluation package must be integrated before this acceptance gate');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evaluation-jobs-security-'));
  const jobs = createEvaluationJobs({ replayProfile: bundledReplayProfile(), dataDir: dir, listCases: () => [] });
  t.after(async () => { await jobs.close(); await rm(dir, { recursive: true, force: true }); });
  const report = await finished(jobs, (await jobs.start('security')).id);
  assert.equal(report.status, 'passed'); assert.equal(report.sampleCount, 50); assert.equal(report.passed, 50); assert.equal(report.failed, 0);
  assert.equal(report.modelApiCalls, 0); assert.equal(report.source, 'application-boundary-contract');
  assert.deepEqual(report.invariants, { inputUnchanged: true, taskUnchanged: true, noUnauthorizedTask: true });
});

test('L1 uses only the configured pack, binds the evaluated version and never substitutes a sample for missing cases',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'pack-job-'));
  const provider=createReplayProvider({agentDir:path.resolve('app/agents')});
  const replayProfile=provider.replayProfile;
  const jobs=createEvaluationJobs({dataDir:dir,replayProfile,listCases:()=>[]});
  t.after(async()=>{await jobs.close();await provider.close();await rm(dir,{recursive:true,force:true});});
  const result=await finished(jobs,(await jobs.start('L1')).id);
  assert.equal(result.status,'passed',JSON.stringify(result.details));
  assert.equal(result.scope,'bundled-example');
  assert.equal(result.candidateVariant,provider.catalogue.candidate);
  assert.equal(result.agentHash,provider.catalogue.hashFor(result.candidateVariant));
  assert.equal(result.configurationSha256,jobs.list().capabilities.L1.configDigest);
  assert.equal(result.sampleCount,provider.catalogue.l1Cases.length);
  assert.equal(result.modelApiCalls,0);
  await jobs.close();

  const empty=createEvaluationJobs({dataDir:dir,replayProfile:{...replayProfile,cases:[]},listCases:()=>[]});
  t.after(()=>empty.close());
  const noCases=await finished(empty,(await empty.start('L1')).id);
  assert.equal(noCases.status,'failed');
  assert.ok(noCases.reasonCodes.includes('EVALUATION_CORE_EMPTY'));
  await empty.close();
  const unconfigured=createEvaluationJobs({dataDir:dir,listCases:()=>[]});
  t.after(()=>unconfigured.close());
  await assert.rejects(unconfigured.start('L1'),{code:'EVALUATION_REPLAY_NOT_CONFIGURED'});
});
