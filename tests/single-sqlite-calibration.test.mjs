import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { withApplication, login, request, startDemo } from '../scripts/test-helpers.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

test('one application database stores immediate platform facts, evaluation jobs and both reviewed datasets', async () => {
  await withApplication(async ({ app, provider, dataDir, baseUrl }) => {
    const alice = await login(baseUrl), admin = await login(baseUrl, 'admin');
    for (const taskId of ['regression-source', 'calibration-source']) {
      const { threadId } = await startDemo(baseUrl, alice.token, provider, taskId);
      await request(baseUrl, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId, taskId, rating: 'down', text: `${taskId} review` } });
    }
    const { items } = await request(baseUrl, '/admin/queue', { token: admin.token });
    assert.equal(items.length, 2);
    const base = { verdict: 0, mode: 'blind', openNote: 'Review note', correctedOutput: 'One acceptable correction.' };
    const annotation = (queueId, extra) => request(baseUrl, '/admin/annotations', { token: admin.token, method: 'POST', body: { queueId, ...base, ...extra }, status: 400 });
    await annotation(items[0].id, { assertionSpec: { layer: 'L1', expectedStatus: 'completed' } });
    await annotation(items[0].id, { targetDataset: '', assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer' } });
    await annotation(items[0].id, { assertionSpec: { layer: 'L2', rubric: { id: 'r', version: '1', instruction: 'Judge the answer.' } } });
    await annotation(items[1].id, { targetDataset: 'calibration', assertionSpec: { layer: 'L2', rubric: { id: 'r', version: '1', instruction: ' ' } } });
    await annotation(items[1].id, { targetDataset: 'calibration', assertionSpec: { layer: 'L2', rubric: { id: 'r', version: '1', instruction: 'Judge the answer.' }, expectedStatus: 'completed' } });
    await annotation(items[1].id, { targetDataset: 'calibration', assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer' } });
    const regression = await request(baseUrl, '/admin/annotations', { token: admin.token, method: 'POST', body: { queueId: items[0].id, ...base, assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer' } }, status: 201 });
    const calibration = await request(baseUrl, '/admin/annotations', { token: admin.token, method: 'POST', body: { queueId: items[1].id, ...base, targetDataset: 'calibration', assertionSpec: { layer: 'L2', rubric: { id: 'binary-doc', version: '1', instruction: 'Pass when the document preserves the 500-file limit.' } } }, status: 201 });
    assert.equal(regression.case.targetDataset, 'regression');
    assert.equal(regression.case.assertionSpec.layer, 'L1');
    assert.equal(calibration.case.targetDataset, 'calibration');
    assert.deepEqual(calibration.case.assertionSpec, { layer: 'L2', rubric: { id: 'binary-doc', version: '1', instruction: 'Pass when the document preserves the 500-file limit.' } });
    const dataset = await request(baseUrl, '/admin/dataset', { token: admin.token });
    const exported = await request(baseUrl, '/admin/dataset/export', { token: admin.token, method: 'POST', body: {} });
    assert.deepEqual(dataset.cases, exported.cases);
    assert.deepEqual(new Set(exported.cases.map(row => row.targetDataset)), new Set(['regression', 'calibration']));

    const started = await request(baseUrl, '/admin/evals', { token: admin.token, method: 'POST', body: { stage: 'L1' }, status: 202 });
    let run;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      run = (await request(baseUrl, '/admin/evals', { token: admin.token })).runs.find(row => row.id === started.run.id);
      if (!['queued', 'running'].includes(run?.status)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(run.status, 'passed', JSON.stringify(run));
    assert.equal(run.regressionCaseCount, 1);
    assert.equal(run.excludedCalibrationCases, 1);

    const files = await readdir(dataDir);
    assert.ok(files.includes('eval-trace.sqlite'));
    assert.ok(files.includes('application-lock.sqlite'));
    assert.ok(!files.includes('platform.sqlite'));
    assert.ok(!files.includes('evaluation-jobs.sqlite'));
    const db = new DatabaseSync(path.join(dataDir, 'eval-trace.sqlite'));
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
      for (const name of ['sessions', 'tasks', 'turns', 'platform_sessions', 'platform_tasks', 'platform_turns', 'platform_usage', 'platform_events', 'workspace_facts', 'outbox', 'evaluation_jobs']) assert.ok(tables.includes(name), name);
      assert.ok(!tables.includes('platform_journal'));
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM platform_sessions').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM platform_tasks').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM platform_turns').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM platform_usage').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM platform_events').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evaluation_jobs').get().n, 1);
    } finally { db.close(); }
    assert.equal((await request(baseUrl, '/admin/flywheel', { token: admin.token })).factDeliveryPending, 0);
  });
});

test('the optional outbox worker delivers a directly written row from eval-trace.sqlite', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'single-sqlite-outbox-'));
  const provider = createReplayProvider();
  const delivered = [];
  const app = createApplication({ dataDir, provider, annotationQueueId: 'review', transport: {
    async traceExists() { return true; },
    async deliver(item) { delivered.push(item.id); return true; },
  } });
  await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const alice = await login(app.baseUrl), admin = await login(app.baseUrl, 'admin');
  const { threadId } = await startDemo(app.baseUrl, alice.token, provider, 'outbox-source');
  await request(app.baseUrl, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId, taskId: 'outbox-source', rating: 'down' } });
  const db = new DatabaseSync(path.join(dataDir, 'eval-trace.sqlite'));
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1); }
  finally { db.close(); }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && delivered.length === 0) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(delivered.length, 1);
  const flywheel = await request(app.baseUrl, '/admin/flywheel', { token: admin.token });
  assert.equal(flywheel.outbox.completed, 1);
  assert.equal(flywheel.factDeliveryPending, 0);
  assert.ok(!(await readdir(dataDir)).includes('platform.sqlite'));
});
