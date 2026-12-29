import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createEvaluationJobs } from '../app/server/evaluation-jobs.mjs';
import { createLiveEvaluationRunner } from '../app/server/live-evaluation.mjs';
import { createReleaseControl } from '../app/server/release-control.mjs';
import { createRolloutEngine, ensureRolloutSchema } from '../app/server/rollout.mjs';
import { transaction } from '../app/core/sql.mjs';
import { createRedactor } from '../app/observability/redaction.mjs';
import { DAY } from '../app/eval/release-readiness.mjs';
import { liveFixture } from './live-binding-support.mjs';

async function setup(t) {
  let jobs;
  t.after(() => jobs?.close());
  const f = await liveFixture(t);
  jobs = createEvaluationJobs({ dataDir: join(f.root, 'jobs'), listCases: () => [],
    liveRunner: createLiveEvaluationRunner(f) });
  async function run(stage) {
    const { id } = await jobs.start(stage);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = jobs.list().runs.find(r => r.id === id);
      if (!['queued', 'running'].includes(result.status)) return result;
      await delay(5);
    }
    assert.fail('Live protocol job did not finish');
  }
  return { ...f, jobs, run };
}

// Only L1, security and shadow volume are controlled prerequisites here.
// Both live stages come from the persisted driver and the real paired runner.
function release(t, jobs, catalogue) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE users(id TEXT, username TEXT); CREATE TABLE sessions(id TEXT);
    CREATE TABLE tasks(id TEXT, owner_id TEXT, session_id TEXT, agent_hash TEXT, agent_variant TEXT,
      status TEXT, created_ms INTEGER, updated_ms INTEGER);
    CREATE TABLE turns(owner_id TEXT, task_id TEXT)`);
  ensureRolloutSchema(db);
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const now = () => clock;
  const local = { status: 'passed', sampleCount: 1 };
  const hash = catalogue.hashFor(catalogue.candidate);
  const open = loaded => createReleaseControl({ db, now, transaction: fn => transaction(db, fn),
    rollout: createRolloutEngine({ db, provider: { catalogue: loaded, mode: 'native' }, instanceId: 'test', now }),
    platform: { redactor: createRedactor(), audit() {} }, jobs: { list() {
      const { runs, capabilities } = jobs.list();
      return { capabilities: { ...capabilities, L1: { available: true, configDigest: hash } },
        runs: [...runs, { ...local, stage: 'security' }, { ...local, stage: 'L1', agentId: catalogue.agentId,
          agentHash: hash, scope: 'agent-pack', candidateVariant: catalogue.candidate, configurationSha256: hash }] };
    } } });
  let service = open(catalogue);
  const admin = { id: 'test-admin', username: 'test-admin' };
  const advance = target => service.change(admin, { action: 'advance', target, reason: 'test', revision: service.overview().revision });
  service.configure(admin, { stableVersion: catalogue.stable, canaryVersion: catalogue.candidate });
  const policy = advance('shadow');
  assert.ok(service.overview().step.blockers.includes('OBSERVE_24H'));
  const shadow = db.prepare("INSERT INTO shadow_runs(id,experiment_id,canary_hash,status,elapsed_ms,created_ms,live) VALUES(?,?,?,'completed',10,?,1)");
  for (let i = 0; i < 50; i++) shadow.run('test-' + i, policy.experimentId, hash, clock);
  clock += DAY;
  return { advance: () => advance('canary_5'), blockers: () => service.overview().step.blockers,
    restart(loaded) { service = open(loaded); } };
}

for (const arm of ['candidate', 'baseline']) {
  test('replacing the ' + arm + ' skill under the same version invalidates both independent live stages', async t => {
    const { jobs, run, state, replace } = await setup(t);
    const before = state.catalogue;
    for (const stage of ['L2', 'L3']) {
      const result = await run(stage);
      assert.equal(result.status, 'passed', JSON.stringify(result.reasonCodes));
    }
    const matched = release(t, jobs, before);
    assert.deepEqual(matched.blockers(), []);
    assert.equal(matched.advance().mode, 'canary');
    const stored = release(t, jobs, before);
    await replace(arm);
    const after = state.catalogue, variant = arm === 'baseline' ? after.stable : after.candidate;
    assert.notEqual(before.hashFor(variant), after.hashFor(variant));
    // A restart can load the replacement before the stored policy is rebound.
    stored.restart(after);
    assert.deepEqual(stored.blockers(), ['L2_REQUIRED', 'L3_REQUIRED']);
    assert.throws(stored.advance, { code: 'RELEASE_GATE_BLOCKED' });
    const changed = release(t, jobs, after);
    assert.deepEqual(changed.blockers(), ['L2_REQUIRED', 'L3_REQUIRED']);
    assert.throws(changed.advance, { code: 'RELEASE_GATE_BLOCKED' });
    const fresh = await run('L2');
    assert.equal(fresh.reports[arm].agentHash, after.hashFor(variant));
    assert.equal(fresh.reports[arm].selectedModel, state.model);
    assert.deepEqual(changed.blockers(), ['L3_REQUIRED']);
    assert.throws(changed.advance, { code: 'RELEASE_GATE_BLOCKED' });
    assert.equal((await run('L3')).status, 'passed');
    assert.equal(changed.advance().mode, 'canary');
  });
}

test('a missing build, a mixed turn or a contradicted generation model cannot authorize the requested build', async t => {
  const { config, jobs, run, state, judgeCalls } = await setup(t);
  const rollout = release(t, jobs, state.catalogue);
  config.candidateHash = state.catalogue.hashFor(config.candidateVariant);
  config.baselineHash = state.catalogue.hashFor(config.baselineVariant);
  const mutations = [
    turn => { delete turn.agentHash; },
    turn => { turn.agentHash = config.baselineHash; },
    turn => { turn.selectedModel = 'different'; },
  ];
  for (const mutate of mutations) {
    state.alter = (turn, round) => { if (turn.variant === config.candidateVariant && round === 1) mutate(turn); };
    const invalid = await run('L2');
    assert.equal(invalid.status, 'failed');
    assert.deepEqual(invalid.reasonCodes, ['LIVE_BUILD_BINDING_INVALID']);
    assert.equal(judgeCalls(), 0);
    assert.ok(rollout.blockers().includes('L2_REQUIRED'));
  }
  state.alter = null;
  assert.equal((await run('L2')).status, 'passed');
  state.model = 'test-generator-v2';
  assert.equal((await run('L3')).status, 'passed');
  assert.throws(rollout.advance, { code: 'RELEASE_GATE_BLOCKED' });
  assert.equal((await run('L2')).status, 'passed');
  assert.equal(rollout.advance().mode, 'canary');
});

test('a prior bound baseline must agree internally and with the fresh execution before judging', async t => {
  const { config, run, replace, judgeCalls } = await setup(t);
  const { reports } = await run('L2');
  const prior = reports.baseline;
  const save = report => writeFile(config.baselinePath, JSON.stringify({
    variant: config.baselineVariant, datasetSha256: report.datasetSha256, report,
  }));
  await save(prior);
  assert.equal((await run('L2')).status, 'passed');
  const before = judgeCalls();
  const inconsistent = structuredClone(prior);
  inconsistent.results[0].trials[0].agentHash = reports.candidate.agentHash;
  await save(inconsistent);
  await assert.rejects(run('L2'), { code: 'LIVE_BASELINE_BINDING_INVALID', status: 409 });
  await save(prior);
  await replace('baseline');
  const mismatch = await run('L3');
  assert.equal(mismatch.status, 'failed');
  assert.deepEqual(mismatch.reasonCodes, ['LIVE_BASELINE_BINDING_INVALID']);
  assert.ok(mismatch.reports.baseline.totalCost > 0);
  assert.equal(mismatch.reports.candidate, undefined);
  assert.equal(judgeCalls(), before);
});

test('a protocol with only variant names cannot acquire build identities from configuration', async t => {
  const { config, run, state, jobs } = await setup(t);
  config.candidateHash = state.catalogue.hashFor(config.candidateVariant);
  config.baselineHash = state.catalogue.hashFor(config.baselineVariant);
  state.alter = turn => { delete turn.agentHash; delete turn.selectedModel; delete turn.usage.selectedModel; };
  for (const stage of ['L2','L3']) {
    const output = await run(stage);
    assert.equal(output.reports.baseline.agentHash, undefined);
    assert.equal(output.reports.candidate.agentHash, undefined);
  }
  const rollout = release(t, jobs, state.catalogue);
  assert.deepEqual(rollout.blockers(), ['L2_REQUIRED', 'L3_REQUIRED']);
  assert.throws(rollout.advance, { code: 'RELEASE_GATE_BLOCKED' });
});
