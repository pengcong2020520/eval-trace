import { randomUUID } from 'node:crypto';
import { DAY, nextStep, stageOf } from '../eval/release-readiness.mjs';

function conflict(code, status = 409) {
  throw Object.assign(new Error(code), { code, status });
}

function stageEvidence(jobs, policy) {
  const { runs = [], capabilities = {} } = jobs?.list() || {};
  return ['L1', 'L2', 'L3', 'security'].map(stage => {
    const run = runs.find(r => r.stage === stage);
    const live = stage === 'L2' || stage === 'L3';
    const matched = !live || (run?.source === 'live-model' && run.candidateVariant === policy.canaryVersion
      && run.baselineVariant === policy.stableVersion && run.releaseGate?.passed === true
      && capabilities[stage]?.available && run.configurationSha256 && run.configurationSha256 === capabilities[stage].configDigest);
    const multiTurn = stage === 'L3' ? run?.multiTurn ?? null : null;
    const complete = stage !== 'L3' || (multiTurn?.passed === true && multiTurn.scenarios > 0
      && multiTurn.trials === 3 * multiTurn.scenarios && multiTurn.retained === multiTurn.trials);
    return { stage, runId: run?.id ?? null, status: run?.status || 'missing', updatedAt: run?.updatedAt || null,
      passed: run?.status === 'passed' && Boolean(matched) && complete && run.sampleCount > 0, multiTurn,
      reasons: run?.reasonCodes || capabilities[stage]?.reasonCodes || [],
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
  const last = () => db.prepare('SELECT revision,at,managed FROM release_log WHERE agent=? ORDER BY revision DESC LIMIT 1').get(agent)
    || { revision: 0, at: null, managed: 0 };
  const clean = text => {
    if (typeof text !== 'string' || !text.trim() || text.length > 300) conflict('REASON_REQUIRED', 400);
    return platform.redactor.text(text.trim());
  };
  function record(user, action, reason, before, after, managed, evidence = {}) {
    const at = now(), actor = user?.username || 'watchdog';
    const receipt = { from: stageOf(before), to: stageOf(after), experimentId: after.experimentId,
      stableVersion: after.stableVersion, stableHash: after.stableHash, canaryVersion: after.canaryVersion,
      canaryHash: after.canaryHash, rollbackEpoch: after.rollbackEpoch, thresholds: before.thresholds,
      currency: before.currency, ...evidence };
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
    const policy = rollout.policy(), latest = last(), stages = stageEvidence(jobs, policy);
    const safety = rollout.safety({ since: latest.managed ? latest.at : 0 });
    const shadow = rollout.shadowSummary();
    const ab = policy.mode === 'ab_50_50' ? rollout.abMetrics(safety) : null;
    const step = nextStep({ policy, managed: Boolean(latest.managed), startedAt: latest.at, now: now(), stages, shadow, safety, ab });
    return { revision: latest.revision, policy, stages, safety, shadow, ab, step };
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
      if (rollout.live && (input.mode ?? before.mode) !== 'off') conflict('USE_GATED_RELEASE');
      if (last().managed && before.mode !== 'off') conflict('MANAGED_RELEASE_ACTIVE');
      if (input.mode === 'full') conflict('USE_GATED_RELEASE');
      return record(user, 'configure', 'console', before, rollout.configure(input), false);
    });
  }

  function rollback(user, reason = 'console', safety = null) {
    const before = rollout.policy();
    if (before.mode === 'off') conflict('NO_ACTIVE_ROLLOUT');
    const evidence = { safety: safety || rollout.safety() };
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
      const { policy, stages, shadow, safety, step, ab } = progress();
      if (!step.ready || input.target !== step.next) conflict('RELEASE_GATE_BLOCKED');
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
        { stages, shadow, safety, experiment: ab?.evidence ?? null, split: ab?.split ?? null });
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
        const verification = rollout.safety({ since: row.at + 1, recovery: JSON.parse(row.receipt) });
        if (verification.status !== 'measured' || verification.report.breached) conflict('RECOVERY_EVIDENCE_REQUIRED');
        db.prepare("UPDATE release_incidents SET state='resolved',resolved_ms=?,resolution=?,verification=? WHERE revision=?")
          .run(now(), resolution, JSON.stringify(verification), input.revision);
      } else conflict('INCIDENT_CHANGED');
      platform.audit(user.id, 'incident_' + input.action, { revision: row.revision });
      return { revision: row.revision, action: input.action };
    });
  }

  return { overview, configure, monitor, change, incident, emergency: user => transaction(() => rollback(user)) };
}
