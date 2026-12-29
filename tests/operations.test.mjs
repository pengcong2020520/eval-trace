import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { DAY, inspectSplit, splitProbability } from '../app/eval/release-readiness.mjs';
import { ensureRolloutSchema, createRolloutEngine } from '../app/server/rollout.mjs';
import { createReleaseControl } from '../app/server/release-control.mjs';
import { createRedactor } from '../app/observability/redaction.mjs';

test('split test counts people, detects bad assignments and sample ratio mismatch', () => {
  assert.equal(splitProbability(0, 0), null);
  assert.equal(splitProbability(0, 4), 0.125);
  assert.equal(splitProbability(20000, 20000), 1);
  assert.ok(Math.abs(splitProbability(1, 9) - 22 / 1024) < 1e-10);
  const policy = { mode: 'ab_50_50', stableVersion: 'a', stableHash: 'A', canaryVersion: 'b', canaryHash: 'B',
    windowEnd: new Date(5000).toISOString(), minUsersPerArm: 5, minTasksPerArm: 5 };
  const make = (owner_id, canary = false) => ({ owner_id, status: 'completed', assigned: true,
    agent_variant: canary ? 'b' : 'a', agent_hash: canary ? 'B' : 'A' });
  const samples = Array.from({ length: 60 }, (_, i) => make(i));
  for (let i = 0; i < 80; i++) samples.push(make(80, true));
  const split = inspectSplit(policy, samples, 10);
  assert.deepEqual(split.arms[1], { users: 1, tasks: 80 });
  assert.ok(split.reasons.includes('AB_SAMPLE_RATIO_MISMATCH'));
  assert.ok(split.reasons.includes('EXPERIMENT_WINDOW_NOT_FROZEN'));
  assert.ok(split.reasons.includes('AB_SAMPLE_UNDERPOWERED'));
  const invalid = inspectSplit(policy, [make(1), make(1, true), { ...make(2), status: 'running' }, { ...make(3), assigned: false }], 5100);
  assert.ok(invalid.reasons.includes('AB_VARIANT_MISMATCH'));
  assert.ok(invalid.reasons.includes('AB_IMMATURE_OR_INVALID_TASK'));
  assert.ok(invalid.reasons.includes('OVERLAPPING_USER_CLUSTERS'));
});

function harness(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE users(id TEXT, username TEXT); CREATE TABLE sessions(id TEXT);' +
    'CREATE TABLE tasks(id TEXT, owner_id TEXT, session_id TEXT, agent_hash TEXT, agent_variant TEXT, status TEXT, created_ms INTEGER, updated_ms INTEGER);' +
    'CREATE TABLE turns(owner_id TEXT, task_id TEXT, result_json TEXT, elapsed_ms INTEGER, trace_id TEXT, created_ms INTEGER);' +
    'CREATE TABLE artifact_adoptions(owner_id TEXT,task_id TEXT,distance REAL,created_ms INTEGER);' +
    'CREATE TABLE feedback(owner_id TEXT,task_id TEXT,rating TEXT,updated_ms INTEGER,step_index INTEGER)');
  ensureRolloutSchema(db);
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const now = () => clock, tick = ms => { clock += ms; };
  const catalogue = loadVersionedCatalogue();
  const provider = { catalogue, evidenceMode: 'live-model' };
  const rollout = createRolloutEngine({ db, provider, instanceId: 'test', now });
  const audit = [];
  function simulatedReport(variant, stage) {
    const build = { agentHash:catalogue.hashFor(variant), selectedModel:'test-runtime' };
    const repeats = stage === 'L3' ? 3 : 1;
    return { ...build, variant, source:'live-model', liveEvidenceComplete:true, sampleCount:6,
      results:Array.from({length:6/repeats},()=>({trials:Array.from({length:repeats},()=>({...build}))})) };
  }
  const runs = ['L1','L2','L3','security'].map(stage => ({
    ...(['L2','L3'].includes(stage) ? {reports:{
      baseline:simulatedReport(catalogue.stable,stage), candidate:simulatedReport(catalogue.candidate,stage),
    }} : {}),
    stage, id: stage, configurationSha256: stage, multiTurn: { passed: true, scenarios: 1, trials: 3, retained: 3 }, status: 'passed', source: 'live-model', sampleCount: 6, metrics: { candidate: { passHatK: 1 } },
    scope:'agent-pack', agentId:catalogue.agentId, agentHash:catalogue.hashFor(catalogue.candidate),
    baselineVariant: catalogue.stable, candidateVariant: catalogue.candidate, releaseGate: { passed: true },
  }));
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const platform = { redactor: createRedactor(), audit: (...args) => audit.push(args) };
  const capabilities = { L1: { available:true, configDigest:'L1' }, L2: { available: true, configDigest: 'L2' }, L3: { available: true, configDigest: 'L3' } };
  const restart = () => createReleaseControl({ db, rollout, now, platform, transaction, jobs: { list: () => ({ runs, capabilities }) } });
  const service = restart();
  const admin = { id: 'real-id', username: 'operator' };
  function advance(target, revision = service.overview().revision) {
    return service.change(admin, { target, revision, action: 'advance', reason: 'release test' });
  }
  let serial = 0;
  function tasks({ stable = 0, canary = 0, cost = 0.05, recovery = false, source = 'live-model', status = 'completed' }) {
    const added = [0, 0];
    const start = serial;
    while (added[0] < stable || added[1] < canary) {
      assert.ok(serial - start < 10000);
      const id = 'u' + serial++;
      const route = recovery ? { variant: catalogue.stable, hash: catalogue.hashFor(catalogue.stable), experimentId: null } : rollout.resolveSession(id);
      const i = Number(route.variant === catalogue.candidate);
      if (added[i] >= (i ? canary : stable)) continue;
      db.prepare('INSERT INTO users VALUES(?,?)').run(id, id);
      db.prepare('INSERT INTO sessions(id,agent_variant,agent_hash,experiment_id) VALUES(?,?,?,?)').run(id, route.variant, route.hash, route.experimentId);
      db.prepare("INSERT INTO tasks(id,owner_id,session_id,agent_hash,agent_variant,status,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?)")
        .run(id, id, id, route.hash, route.variant, status, clock, clock);
      const usage = { source, estimatedCost: cost, currency: 'CNY', priced: true };
      db.prepare('INSERT INTO turns VALUES(?,?,?,?,?,?)').run(id, id, JSON.stringify({ usage }), 280, 'trace-' + id, clock);
      if (i || added[i] < 2) db.prepare('INSERT INTO artifact_adoptions VALUES(?,?,?,?)').run(id, id, 0, clock);
      added[i]++;
    }
  }
  function shadow() {
    advance('shadow');
    const policy = rollout.policy();
    const insert = db.prepare("INSERT INTO shadow_runs(id,experiment_id,canary_hash,status,elapsed_ms,created_ms,live) VALUES(?,?,?,'completed',200,?,1)");
    for (let i = 0; i < 50; i++) insert.run('shadow' + i, policy.experimentId, policy.canaryHash, clock);
  }
  return { admin, service, tick, tasks, advance, shadow, rollout, audit, restart, runs, db };
}

test('a pre-binding stage receipt cannot unlock a release without both actual builds',t=>{
  const {runs,advance,shadow,tick}=harness(t);
  shadow();tick(DAY);
  for(const run of runs.filter(r=>r.reports)){
    const reports=run.reports;
    delete run.reports;
    assert.throws(()=>advance('canary_5'),{code:'RELEASE_GATE_BLOCKED'});
    run.reports=reports;
  }
  advance('canary_5');
});

test('a demonstration, another agent or stale L1 evidence cannot unlock a candidate',t=>{
  const {runs,advance,shadow,tick}=harness(t);
  shadow();tick(DAY);
  const l1=runs.find(run=>run.stage==='L1');
  for(const [key,value] of Object.entries({scope:'bundled-example',agentId:'unrelated',agentHash:'wrong',
    candidateVariant:'unrelated',configurationSha256:'old'})){
    const original=l1[key];
    l1[key]=value;
    assert.throws(()=>advance('canary_5'),{code:'RELEASE_GATE_BLOCKED'});
    l1[key]=original;
  }
  advance('canary_5');
});

test('managed release rechecks stages and windows, isolates AB, and keeps monitoring after full rollout', t => {
  const { admin, service, advance, tick, shadow, tasks, rollout, runs, db } = harness(t);
  assert.throws(() => service.configure(admin, { mode: 'canary', canaryWeightPct: 100 }), { code: 'USE_GATED_RELEASE' });
  assert.throws(() => advance('full'), { code: 'RELEASE_GATE_BLOCKED' });
  shadow();
  assert.throws(() => advance('canary_5'), { code: 'RELEASE_GATE_BLOCKED' });
  tick(DAY);
  runs[2].candidateVariant = 'another-version';
  assert.throws(() => advance('canary_5'), { code: 'RELEASE_GATE_BLOCKED' });
  runs[2].candidateVariant = rollout.policy().canaryVersion;
  runs[2].multiTurn.retained = 2;
  assert.throws(() => advance('canary_5'), { code: 'RELEASE_GATE_BLOCKED' });
  runs[2].multiTurn.retained = 3;
  const first = advance('canary_5');
  tick(DAY);
  tasks({ stable: 50, canary: 19 });
  assert.throws(() => advance('canary_20'), { code: 'RELEASE_GATE_BLOCKED' });
  tasks({ canary: 1 });
  assert.equal(advance('canary_20').experimentId, first.experimentId);
  tick(DAY);
  assert.throws(() => advance('ab_50_50'), { code: 'RELEASE_GATE_BLOCKED' });
  tasks({ canary: 20 });
  const ab = advance('ab_50_50');
  assert.notEqual(ab.experimentId, first.experimentId);
  assert.equal(service.overview().ab.split.arms[0].users, 0);
  tick(7 * DAY - 30000);
  tasks({ stable: 24, canary: 24 });
  assert.throws(() => advance('full'), { code: 'RELEASE_GATE_BLOCKED' });
  tick(30001);
  const closed = service.overview();
  assert.equal(closed.ab.split.arms[1].users, 24);
  assert.equal(closed.ab.evidence.canPromote, true);
  assert.equal(advance('full').mode, 'full');
  assert.equal(service.overview().history[0].experiment.digest, closed.ab.evidence.digest);
  tick(DAY);
  tasks({ canary: 20, cost: 1 });
  service.monitor();
  assert.equal(rollout.policy().mode, 'off');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM release_incidents').get().n, 1);
});

test('rollback pins the offending build, and requires a fresh, measured stable cohort to close', t => {
  const { admin, service, tick, shadow, advance, tasks, restart, rollout, audit } = harness(t);
  shadow();
  tick(DAY);
  const policy = advance('canary_5');
  tasks({ stable: 100, canary: 20, cost: 1 });
  service.monitor();
  service.monitor();
  const next = restart(), { incidents, revision, history } = next.overview();
  assert.equal(incidents.length, 1);
  assert.equal(history[0].action, 'auto_rollback');
  assert.equal(incidents[0].snapshot.safety.samples, 20);
  assert.equal(incidents[0].snapshot.safety.report.avgCost, 1);
  assert.equal(rollout.dispatchBlock({ agent_hash: policy.canaryHash }).error, 'CANARY_ROLLED_BACK');
  assert.throws(() => advance('shadow'), { code: 'RELEASE_GATE_BLOCKED' });
  const act = (action, user = admin) => next.incident(user, { revision, action, reason: 'verified', ownerId: 'untrusted' });
  act('claim');
  assert.throws(() => act('claim'), { code: 'INCIDENT_CHANGED' });
  assert.throws(() => act('resolve', { username: 'other' }), { code: 'INCIDENT_CHANGED' });
  assert.throws(() => act('resolve'), { code: 'RECOVERY_EVIDENCE_REQUIRED' });
  tick(1);
  tasks({ stable: 20, recovery: true, source: 'fixture' });
  assert.throws(() => act('resolve'), { code: 'RECOVERY_EVIDENCE_REQUIRED' });
  tick(301000);
  tasks({ stable: 20, recovery: true });
  act('resolve');
  const receipt = next.overview().incidents[0];
  assert.equal(receipt.owner, admin.username);
  assert.equal(receipt.state, 'resolved');
  assert.equal(receipt.recovery.samples, 20);
  assert.equal(audit.at(-1)[0], admin.id);
  assert.throws(() => act('resolve'), { code: 'INCIDENT_CHANGED' });
});

test('unbilled failures still halt live traffic without inventing costs', t => {
  const { service, shadow, advance, tasks, tick, db } = harness(t);
  shadow();
  tick(DAY);
  advance('canary_5');
  tasks({ canary: 20, status: 'failed' });
  db.exec("UPDATE turns SET result_json='{}'");
  service.monitor();
  const { policy, incidents } = service.overview();
  assert.equal(policy.mode, 'off');
  assert.equal(incidents[0].snapshot.safety.report.avgCost, null);
  assert.equal(incidents[0].snapshot.safety.report.errorRate, 1);
});

test('a sparse window warns once across restarts without permitting rollout or automatic rollback', t => {
  const { service, shadow, advance, tasks, tick, db, restart, audit } = harness(t);
  shadow();
  tick(DAY);
  advance('canary_5');
  tasks({canary:1});
  db.exec('UPDATE turns SET elapsed_ms=96000');
  service.monitor();
  const next=restart();
  next.monitor();
  const snapshot=next.overview();
  assert.equal(snapshot.policy.mode,'canary');
  assert.equal(snapshot.step.ready,false);
  assert.equal(snapshot.safety.status,'insufficient');
  assert.equal(snapshot.safety.report.breached,false);
  assert.equal(snapshot.warnings.length,1);
  assert.equal(snapshot.warnings[0].signal.elapsedMs,96000);
  assert.ok(snapshot.warnings[0].signal.traceId.startsWith('trace-'));
  assert.equal(audit.filter(a=>a[1]==='rollout_low_volume_warning').length,1);
  tick(300001);
  next.monitor();
  assert.ok(next.overview().warnings[0].ended);
  tasks({canary:1,status:'failed'});
  next.monitor();
  assert.equal(next.overview().warnings[0].signal.failed,1);
  tasks({canary:19,status:'failed'});
  next.monitor();
  assert.equal(next.overview().policy.mode,'off');
  assert.equal(next.overview().warnings.length,2);
  assert.ok(next.overview().warnings.every(w=>w.ended));
});
