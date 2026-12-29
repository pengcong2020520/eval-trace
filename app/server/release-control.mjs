import defaults from '../eval/defaults.json' with { type: 'json' };
import { validRepeat } from '../eval/stability.mjs';
import { randomUUID } from 'node:crypto';
import { DAY, nextStep, stageOf } from '../eval/release-readiness.mjs';
import { matchesLiveBuild } from './live-builds.mjs';

function conflict(code, status = 409) {
  throw Object.assign(new Error(code), { code, status });
}

function stageEvidence(jobs, policy, versions) {
  const { runs = [], capabilities = {} } = jobs?.list() || {};
  // configure() resolves names again when advancing. Check the loaded
  // catalogue too, in case the stored rollout still points to an older pack.
  const current = (variant, hash) => versions.some(v => v.variant === variant && v.hash === hash);
  const bound = run => current(policy.stableVersion, policy.stableHash) && current(policy.canaryVersion, policy.canaryHash)
    && matchesLiveBuild(run?.reports?.baseline, policy.stableVersion, policy.stableHash, run?.sampleCount)
    && matchesLiveBuild(run?.reports?.candidate, policy.canaryVersion, policy.canaryHash, run?.sampleCount);
  const obligations = jobs?.requiredReceipts?.() ?? [];
  const sameL1Build = (row, digest) => capabilities.L1?.available && row?.scope === 'agent-pack' &&
    row.agentId === policy.agentId && row.agentHash === policy.canaryHash &&
    row.candidateVariant === policy.canaryVersion && row.configurationSha256 &&
    row.configurationSha256 === digest;
  const semantic = runs.find(r => r.stage === 'L2');
  return ['L1', 'L2', 'L3', 'security'].map(stage => {
    const run = runs.find(r => r.stage === stage);
    const live = stage === 'L2' || stage === 'L3';
    // A successful walkthrough or an earlier pack cannot satisfy this
    // release's L1 gate. Security remains an application-wide contract.
    if (stage==='L1' && obligations.length) {
      const reasons = new Set();
      for (const {run:receipt,configDigest} of obligations) {
        if (!receipt) reasons.add('L1_REVIEW_RECEIPT_REQUIRED');
        else if (receipt.status!=='passed' || !(receipt.sampleCount>0)) reasons.add('L1_REVIEW_NOT_PASSED');
        else if (!sameL1Build(receipt,configDigest)) reasons.add('L1_REVIEW_RECEIPT_STALE');
      }
      const passed = reasons.size===0;
      const receipts = obligations.map(item=>item.run).filter(Boolean);
      // Do not expose another owner's case text, identifiers or individual results.
      return { stage, runId:null, status:passed?'passed':'blocked', passed, reasons:[...reasons],
        updatedAt:receipts.length?Math.max(...receipts.map(r=>r.updatedAt)):null,
        sampleCount:receipts.reduce((n,r)=>n+(r.sampleCount??0),0),multiTurn:null,passHatK:null };
    }
    const scopedL1 = stage !== 'L1' || sameL1Build(run,capabilities.L1?.configDigest);
    const buildsMatch = live && bound(run) && (stage !== 'L3' || !bound(semantic) ||
      ['baseline','candidate'].every(arm => run.reports[arm].selectedModel === semantic.reports[arm].selectedModel));
    const matched = !live ? scopedL1 : (buildsMatch && run?.source === 'live-model' && run.candidateVariant === policy.canaryVersion
      && run.baselineVariant === policy.stableVersion && run.releaseGate?.passed === true
      && capabilities[stage]?.available && run.configurationSha256 && run.configurationSha256 === capabilities[stage].configDigest);
    const multiTurn = stage === 'L3' ? run?.multiTurn ?? null : null;
    const repeat=capabilities[stage]?.repeat ?? defaults.stabilityTrials;
    const complete = stage !== 'L3' || (multiTurn?.passed === true && multiTurn.scenarios > 0
      && validRepeat(repeat) && (run.repeat===undefined||run.repeat===repeat)
      && multiTurn.trials === repeat * multiTurn.scenarios && multiTurn.retained === multiTurn.trials);
    return { stage, runId: run?.id ?? null, status: run?.status || 'missing', updatedAt: run?.updatedAt || null,
      passed: run?.status === 'passed' && Boolean(matched) && complete && run.sampleCount > 0, multiTurn,
      reasons: live && run?.status === 'passed' && !buildsMatch ? ['LIVE_BUILD_BINDING_INVALID']
        : run?.reasonCodes || capabilities[stage]?.reasonCodes || [],
      sampleCount: run?.sampleCount ?? null, passHatK: run?.metrics?.candidate?.passHatK ?? null };
  });
}

// Mutations, evidence receipts and audit entries commit together. The
// application holds the exclusive instance lock for the lifetime of the DB.
export function createReleaseControl({ db, rollout, platform, transaction, jobs, now = Date.now }) {
  db.exec('CREATE TABLE IF NOT EXISTS release_log(' +
    'revision INTEGER PRIMARY KEY AUTOINCREMENT,agent TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL,' +
    'action TEXT NOT NULL,reason TEXT NOT NULL,managed INTEGER NOT NULL,receipt TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS release_incidents(' +
    'revision INTEGER PRIMARY KEY REFERENCES release_log(revision),state TEXT NOT NULL,' +
    'owner TEXT,claimed_ms INTEGER,resolved_ms INTEGER,resolution TEXT,verification TEXT)');
  db.exec('CREATE INDEX IF NOT EXISTS ops_recent ON tasks(agent_hash,updated_ms); CREATE INDEX IF NOT EXISTS ops_turns ON turns(owner_id,task_id); CREATE INDEX IF NOT EXISTS ops_sessions ON sessions(experiment_id)');
  db.exec('CREATE TABLE IF NOT EXISTS release_warnings(' +
    'id INTEGER PRIMARY KEY,agent TEXT NOT NULL,revision INTEGER NOT NULL,opened INTEGER NOT NULL,' +
    'ended INTEGER,signal TEXT NOT NULL); CREATE UNIQUE INDEX IF NOT EXISTS active_release_warning ' +
    'ON release_warnings(agent) WHERE ended IS NULL');
  const agent = rollout.agentId;
  const recovering=()=>db.prepare(`SELECT 1 FROM release_incidents i JOIN release_log l USING(revision)
    WHERE l.agent=? AND i.state<>'resolved' LIMIT 1`).get(agent);
  const last = () => db.prepare("SELECT revision,at,managed,json_extract(receipt,'$.drill') AS drill FROM release_log WHERE agent=? ORDER BY revision DESC LIMIT 1").get(agent)
    || { revision: 0, at: null, managed: 0 };
  const clean = text => {
    if (typeof text !== 'string' || !text.trim() || text.length > 300) conflict('REASON_REQUIRED', 400);
    return platform.redactor.text(text.trim());
  };
  function record(user, action, reason, before, after, managed, evidence = {}) {
    const at = now(), actor = user?.username || 'watchdog';
    const receipt = { from: stageOf(before), to: stageOf(after), experimentId: after.experimentId,
      drill: Boolean(evidence.drill), source: evidence.drill ? 'fixture-drill' : rollout.live ? 'live' : 'local',
      stableVersion: after.stableVersion, stableHash: after.stableHash, canaryVersion: after.canaryVersion,
      canaryHash: after.canaryHash, rollbackEpoch: after.rollbackEpoch, thresholds: after.thresholds,
      currency: after.currency, ...evidence };
    const revision = db.prepare('INSERT INTO release_log(agent,at,actor,action,reason,managed,receipt) VALUES(?,?,?,?,?,?,?)')
      .run(agent, at, actor, action, reason, Number(managed), JSON.stringify(receipt)).lastInsertRowid;
    db.prepare('UPDATE release_warnings SET ended=? WHERE agent=? AND ended IS NULL').run(at,agent);
    if (action.endsWith('rollback')) {
      db.prepare("INSERT INTO release_incidents(revision,state) VALUES(?,'open')").run(revision);
    }
    platform.audit(user?.id || 'watchdog', action === 'configure' ? 'rollout_configured' :
      action === 'rollback' ? 'rollout_rolled_back' : 'rollout_' + action,
    { revision, reason, mode: after.mode, experimentId: after.experimentId, rollbackEpoch: after.rollbackEpoch });
    return after;
  }

  function progress() {
    const policy = rollout.policy(), latest = last(), versions = rollout.versions(), stages = stageEvidence(jobs, policy, versions);
    const safety = rollout.safety({ since: latest.managed ? latest.at : 0 });
    const shadow = rollout.shadowSummary();
    const ab = policy.mode === 'ab_50_50' ? rollout.abMetrics(safety) : null;
    const step = nextStep({ policy, managed: Boolean(latest.managed), startedAt: latest.at, now: now(), stages, shadow, safety, ab });
    // Rebinding a candidate must not bypass recovery of a rollback. A drill
    // closes with an explicit drill receipt, never with production evidence.
    if (step.current==='off' && recovering()) {
      step.blockers.push('RECOVERY_REQUIRED');
      step.ready=false;
    }
    return { revision: latest.revision, policy, stages, safety, shadow, ab, step,
      drill: Boolean(latest.drill && policy.mode !== 'off'), drillAvailable: Boolean(rollout.fixture),
      versions, live: rollout.live };
  }

  function overview() {
    const history = db.prepare('SELECT revision,at,actor,action,reason,receipt FROM release_log WHERE agent=? ORDER BY revision DESC LIMIT 20')
      .all(agent).map(({ receipt, ...row }) => ({ ...row, ...JSON.parse(receipt) }));
    const incidents = db.prepare("SELECT i.*, l.at, l.action, l.receipt, l.reason FROM release_incidents i JOIN release_log l USING(revision) WHERE agent=? ORDER BY i.state='resolved',revision DESC LIMIT 50")
      .all(agent).map(({ receipt, verification, ...row }) => {
        const snapshot = JSON.parse(receipt);
        return { ...row, snapshot, recovery: verification ? JSON.parse(verification)
          : rollout.safety({ since: row.at + 1, recovery: snapshot }) };
      });
    const warnings = db.prepare('SELECT revision,opened,ended,signal FROM release_warnings WHERE agent=? ORDER BY id DESC LIMIT 20')
      .all(agent).map(({signal,...row})=>({...row,signal:JSON.parse(signal)}));
    return { ...progress(), history, incidents, warnings, at: now() };
  }

  function configure(user, input) {
    return transaction(() => {
      const before = rollout.policy();
      if (before.mode !== 'off') conflict('CONFIG_REQUIRES_OFF');
      if ((input.mode ?? 'off') !== 'off') conflict('USE_GATED_RELEASE');
      if (input.revision != null && input.revision !== last().revision) conflict('RELEASE_CHANGED');
      if (Object.keys(input).some(key => !['revision','stableVersion','canaryVersion','thresholds','mode','currency',
        'minUsersPerArm','minTasksPerArm','baselineRate','mde','unitAdoptedValue'].includes(key))) conflict('INVALID_ROLLOUT_CONFIG',400);
      if (input.thresholds !== undefined && (!input.thresholds || typeof input.thresholds !== 'object' ||
          Array.isArray(input.thresholds) || Object.keys(input.thresholds).some(k => !Object.hasOwn(before.thresholds,k)))) conflict('INVALID_ROLLOUT_THRESHOLD',400);
      const versions = [input.stableVersion ?? before.stableVersion,input.canaryVersion ?? before.canaryVersion];
      if (before.stableVersion && versions[0]!==before.stableVersion && recovering()) conflict('RECOVERY_REQUIRED');
      if (versions.some(v => typeof v !== 'string' || !v.trim() || v.length > 128) || versions[0] === versions[1]) conflict('INVALID_ROLLOUT_VERSIONS',400);
      return record(user, 'configure', 'console', before, rollout.configure({...input,mode:'off'}), true);
    });
  }

  function rollback(user, reason = 'console', safety = null) {
    const before = rollout.policy();
    if (before.mode === 'off') conflict('NO_ACTIVE_ROLLOUT');
    const evidence = { safety: safety || rollout.safety(), drill: Boolean(last().drill) };
    return record(user, user ? 'rollback' : 'auto_rollback', reason, before, rollout.rollback(), false, evidence);
  }

  function monitor() {
    const policy = rollout.policy();
    if (!['canary', 'ab_50_50', 'full'].includes(policy.mode)) return;
    const latest = last();
    const safety = rollout.safety({since:latest.managed ? latest.at : 0});
    if (safety.report?.breached) {
      return transaction(() => rollback(null, 'SAFETY_BREACH', safety));
    }
    const active = db.prepare('SELECT id FROM release_warnings WHERE agent=? AND ended IS NULL').get(agent);
    if (!active && safety.warning) {
      transaction(() => {
        db.prepare('INSERT INTO release_warnings(agent,revision,opened,signal) VALUES(?,?,?,?)')
          .run(agent,latest.revision,now(),JSON.stringify(safety.warning));
        platform.audit('watchdog','rollout_low_volume_warning',{revision:latest.revision,...safety.warning});
      });
    } else if (active && !safety.warning) {
      // Expiration only closes this window. It does not certify recovery.
      db.prepare('UPDATE release_warnings SET ended=? WHERE id=?').run(now(),active.id);
    }
  }

  function change(user, input) {
    return transaction(() => {
      if (last().revision !== input.revision) conflict('RELEASE_CHANGED');
      const reason = clean(input.reason);
      if (input.action === 'rollback') return rollback(user, reason);
      if (input.action !== 'advance') conflict('INVALID_RELEASE_ACTION', 400);
      const { policy, stages, shadow, safety, step, ab, drill: inDrill } = progress();
      const drill = input.mode === 'fixture-drill';
      if (drill && !rollout.fixture) conflict('REPLAY_ONLY');
      if (step.current !== 'off' && drill !== inDrill) conflict('RELEASE_MODE_CHANGED');
      if (!step.next || input.target !== step.next || (!step.ready && !(drill && step.current !== 'off'))) conflict('RELEASE_GATE_BLOCKED');
      const abStart = step.next === 'ab_50_50', start = now();
      // Keep the 5% cohort sticky at 20%. A/B gets a new identity and
      // window, so prior sticky sessions cannot leak into either arm.
      const options = {
        mode: step.next.startsWith('canary_') ? 'canary' : step.next,
        canaryWeightPct: ({ shadow: 0, canary_5: 5, canary_20: 20, ab_50_50: 50, full: 100 })[step.next],
        ...(step.current === 'off' || abStart ? {
          experimentId: randomUUID(), whitelistUsers: [],
          windowStart: new Date(start).toISOString(), windowEnd: new Date(start + 7 * DAY).toISOString(),
        } : {}),
      };
      return record(user, 'advance', reason, policy, rollout.configure(options), true,
        { stages, shadow, safety, drill, bypassedForDrill: drill ? step.blockers : [], experiment: ab?.evidence ?? null, split: ab?.split ?? null });
    });
  }

  function incident(user, input) {
    return transaction(() => {
      if (!Number.isSafeInteger(input.revision)) conflict('INVALID_INCIDENT', 400);
      const row = db.prepare('SELECT i.*,l.receipt,l.at FROM release_incidents i JOIN release_log l USING(revision) WHERE agent=? AND revision=?')
        .get(agent, input.revision);
      if (!row) conflict('INCIDENT_NOT_FOUND', 404);
      if (input.action === 'claim' && row.state === 'open') {
        db.prepare("UPDATE release_incidents SET state='claimed',owner=?,claimed_ms=? WHERE revision=?")
          .run(user.username, now(), input.revision);
      } else if (input.action === 'resolve' && row.state === 'claimed' && row.owner === user.username) {
        const resolution = clean(input.reason);
        const recovery = JSON.parse(row.receipt);
        const verification = recovery.drill && rollout.fixture && input.mode === 'fixture-drill' && rollout.policy().mode === 'off'
          ? { status:'fixture-drill', live:false } : rollout.safety({ since: row.at + 1, recovery });
        if (verification.status !== 'fixture-drill' && (verification.status !== 'measured' || verification.report.breached)) conflict('RECOVERY_EVIDENCE_REQUIRED');
        db.prepare("UPDATE release_incidents SET state='resolved',resolved_ms=?,resolution=?,verification=? WHERE revision=?")
          .run(now(), resolution, JSON.stringify(verification), input.revision);
      } else conflict('INCIDENT_CHANGED');
      platform.audit(user.id, 'incident_' + input.action, { revision: row.revision });
      return { revision: row.revision, action: input.action };
    });
  }

  if (rollout.live && last().drill && rollout.policy().mode !== 'off') {
    throw new Error('End the fixture drill in replay mode before switching this data directory to live traffic.');
  }
  return { overview, configure, monitor, change, incident, emergency: user => transaction(() => rollback(user)) };
}
