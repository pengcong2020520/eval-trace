import defaults from '../eval/rollout-defaults.json' with { type:'json' };
import { DEFAULT_WORKFLOW_STEPS } from '../agents/catalogue.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { summarizeGuardrails, lowVolumeWarning } from '../eval/guardrails.mjs';
import { inspectSplit, MONITOR_WINDOW } from '../eval/release-readiness.mjs';
import { requiredUsersPerArm, computeABEvidence } from '../eval/ab-statistics.mjs';

const MODES = new Set(['off', 'shadow', 'canary', 'ab_50_50', 'full']);
const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
const parse = (value, fallback) => { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } };
const invalid = (code, message = code) => { throw Object.assign(new Error(message), { code, status: 400 }); };

export function ensureRolloutPolicy(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS rollout_policies(
    agent_id TEXT PRIMARY KEY, experiment_id TEXT, mode TEXT NOT NULL DEFAULT 'off', canary_weight_pct INTEGER NOT NULL DEFAULT 0,
    stable_version TEXT, stable_hash TEXT, canary_version TEXT, canary_hash TEXT,
    whitelist_users_json TEXT NOT NULL DEFAULT '[]', rollback_epoch INTEGER NOT NULL DEFAULT 0, blocked_hashes_json TEXT NOT NULL DEFAULT '[]',
    min_samples INTEGER NOT NULL, max_error_rate REAL NOT NULL, max_review_rate REAL NOT NULL,
    max_p95_ms REAL NOT NULL, max_avg_cost REAL NOT NULL, currency TEXT NOT NULL,
    unit_adopted_value REAL NOT NULL, min_users_per_arm INTEGER NOT NULL, min_tasks_per_arm INTEGER NOT NULL,
    baseline_rate REAL NOT NULL, mde REAL NOT NULL, window_start TEXT, window_end TEXT, updated_ms INTEGER NOT NULL)`);
}

export function ensureRolloutSchema(db) {
  ensureRolloutPolicy(db);
  for (const [name, type] of [['agent_variant', 'TEXT'], ['agent_hash', 'TEXT'], ['experiment_id', 'TEXT'], ['is_whitelist', 'INTEGER NOT NULL DEFAULT 0']])
    if (!db.prepare('PRAGMA table_info(sessions)').all().some((column) => column.name === name)) db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${type}`);
  if (!db.prepare('PRAGMA table_info(tasks)').all().some((column) => column.name === 'is_shadow')) db.exec('ALTER TABLE tasks ADD COLUMN is_shadow INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS shadow_runs(
    id TEXT PRIMARY KEY,
    experiment_id TEXT,
    canary_version TEXT,
    canary_hash TEXT,
    source_task_id TEXT,
    status TEXT NOT NULL,
    elapsed_ms INTEGER NOT NULL,
    error_code TEXT,
    created_ms INTEGER NOT NULL)`);
  if (!db.prepare('PRAGMA table_info(shadow_runs)').all().some(column => column.name === 'live'))
    db.exec('ALTER TABLE shadow_runs ADD COLUMN live INTEGER NOT NULL DEFAULT 0');
}

export function rolloutBucket(instanceId, experimentId, ownerId) {
  return Number.parseInt(hash(`${instanceId}:${experimentId}:${ownerId}`).slice(0, 8), 16) % 100;
}

/** A deterministic Canary/Shadow/A-B funnel over the unified eval-trace.sqlite. */
export function createRolloutEngine({ db, provider, instanceId, now = () => Date.now() }) {
  const q = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const catalogue = provider?.catalogue || provider?.catalog || null;
  const live = ['live-model', 'external-agent'].includes(provider?.evidenceMode) || ['native','external'].includes(provider?.mode);
  const fixture = !live && (provider?.mode ?? 'replay') === 'replay';
  const agentId = catalogue?.agentId || provider?.agentId || 'default-agent';
  const fallbackStable = catalogue?.stable || null;
  const fallbackCandidate = catalogue?.candidate || null;


  const knownVersion = (version) => !catalogue || (version && catalogue.variants?.[version]);
  const hashFor = (version) => (catalogue?.hashFor ? catalogue.hashFor(version) : hash(`version:${version}`));

  function rows() { return q('SELECT * FROM rollout_policies WHERE agent_id=?', agentId) || null; }
  function rawPolicy() {
    const row = rows();
    if (!row) return { agent_id: agentId, experiment_id: null, mode: 'off', canary_weight_pct: 0, stable_version: fallbackStable, stable_hash: fallbackStable ? hashFor(fallbackStable) : null,
      canary_version: fallbackCandidate, canary_hash: fallbackCandidate ? hashFor(fallbackCandidate) : null, whitelist_users_json: '[]', rollback_epoch: 0, blocked_hashes_json: '[]',
      ...defaults.policy, window_start: null, window_end: null };
    return row;
  }
  function policyView(row = rawPolicy()) {
    return { agentId: row.agent_id, experimentId: row.experiment_id, mode: row.mode, canaryWeightPct: row.canary_weight_pct,
      stableVersion: row.stable_version, stableHash: row.stable_hash, canaryVersion: row.canary_version, canaryHash: row.canary_hash,
      whitelistUsers: parse(row.whitelist_users_json, []), rollbackEpoch: row.rollback_epoch, blockedHashes: parse(row.blocked_hashes_json, []),
      currency: row.currency, unitAdoptedValue: row.unit_adopted_value, windowStart: row.window_start, windowEnd: row.window_end,
      minUsersPerArm: row.min_users_per_arm, minTasksPerArm: row.min_tasks_per_arm, baselineRate: row.baseline_rate, mde: row.mde,
      thresholds: { minSamples: row.min_samples, maxErrorRate: row.max_error_rate, maxReviewRate: row.max_review_rate, maxP95Ms: row.max_p95_ms, maxAvgCost: row.max_avg_cost } };
  }
  function versions() { return catalogue?.versions ? catalogue.versions.map((item) => ({ variant: item.variant, version: item.version, hash: item.hash })) : []; }
  const bucket = (experimentId, ownerId) => rolloutBucket(instanceId, experimentId, ownerId);

  function resolveSession(ownerId, username = null) {
    const row = rows();
    if (!row || row.mode === 'off' || !row.experiment_id) return null;
    const whitelist = parse(row.whitelist_users_json, []);
    const whitelisted = whitelist.includes(ownerId) || (username && whitelist.includes(username));
    const canary = row.canary_version;
    const stable = row.stable_version;
    let variant = stable;
    if (whitelisted || row.mode === 'full') variant = canary;
    else if (row.mode === 'canary') variant = bucket(row.experiment_id, ownerId) < row.canary_weight_pct ? canary : stable;
    else if (row.mode === 'ab_50_50') variant = bucket(row.experiment_id, ownerId) < 50 ? canary : stable;
    return { variant, hash: variant === canary ? row.canary_hash : row.stable_hash, experimentId: row.experiment_id, isWhitelist: whitelisted };
  }

  function dispatchBlock(session) {
    if (!session?.agent_hash) return null;
    const row = rows();
    if (!parse(row?.blocked_hashes_json, []).includes(session.agent_hash)) return null;
    return { error: 'CANARY_ROLLED_BACK', stableVersion: row?.stable_version || fallbackStable };
  }

  function configure(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('INVALID_ROLLOUT_POLICY');
    const existing = rawPolicy();
    const mode = input.mode === undefined ? existing.mode : input.mode;
    if (!MODES.has(mode)) invalid('INVALID_ROLLOUT_MODE');
    const experimentId = input.experimentId === undefined ? existing.experiment_id : input.experimentId;
    if (mode !== 'off' && (typeof experimentId !== 'string' || !experimentId.trim())) invalid('EXPERIMENT_ID_REQUIRED');
    const canaryWeightPct = input.canaryWeightPct === undefined ? existing.canary_weight_pct : input.canaryWeightPct;
    if (!Number.isSafeInteger(canaryWeightPct) || canaryWeightPct < 0 || canaryWeightPct > 100) invalid('INVALID_CANARY_WEIGHT');
    const stableVersion = input.stableVersion === undefined ? existing.stable_version : input.stableVersion;
    const canaryVersion = input.canaryVersion === undefined ? existing.canary_version : input.canaryVersion;
    if (!knownVersion(stableVersion)) invalid('UNKNOWN_STABLE_VERSION');
    if (!knownVersion(canaryVersion)) invalid('UNKNOWN_CANARY_VERSION');
    if (mode !== 'off' && (!stableVersion || !canaryVersion || stableVersion === canaryVersion)) invalid('INVALID_ROLLOUT_VERSIONS');
    const stableHash = input.stableHash || (stableVersion ? hashFor(stableVersion) : null);
    const canaryHash = input.canaryHash || (canaryVersion ? hashFor(canaryVersion) : null);
    if (mode !== 'off' && (!stableHash || !canaryHash || stableHash === canaryHash)) invalid('INVALID_ROLLOUT_HASHES');
    const whitelistUsers = input.whitelistUsers === undefined ? parse(existing.whitelist_users_json, []) : input.whitelistUsers;
    if (!Array.isArray(whitelistUsers) || whitelistUsers.some((value) => typeof value !== 'string' || !value.trim())) invalid('INVALID_WHITELIST');
    const currency = input.currency === undefined ? existing.currency : input.currency;
    if (!['CNY', 'USD'].includes(currency)) invalid('INVALID_CURRENCY');
    const thresholds = { ...policyView(existing).thresholds, ...(input.thresholds || {}) };
    for (const [key, value] of Object.entries({ minSamples: thresholds.minSamples, minUsersPerArm: input.minUsersPerArm ?? existing.min_users_per_arm, minTasksPerArm: input.minTasksPerArm ?? existing.min_tasks_per_arm })) {
      if (!Number.isSafeInteger(value) || value < 5) invalid('INVALID_ROLLOUT_THRESHOLD', `${key} is out of range.`);
    }
    for (const value of [thresholds.maxErrorRate, thresholds.maxReviewRate]) if (typeof value !== 'number' || !(value >= 0 && value <= 1)) invalid('INVALID_ROLLOUT_THRESHOLD');
    for (const value of [thresholds.maxP95Ms, thresholds.maxAvgCost, input.unitAdoptedValue ?? existing.unit_adopted_value]) if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid('INVALID_ROLLOUT_THRESHOLD');
    const start = input.windowStart ?? existing.window_start ?? new Date(now() - 7 * 86400000).toISOString();
    const end = input.windowEnd ?? existing.window_end ?? new Date(now() + 30 * 86400000).toISOString();
    if (!Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end)) || Date.parse(end) <= Date.parse(start)) invalid('INVALID_ROLLOUT_WINDOW');
    const blocked = new Set([...parse(existing.blocked_hashes_json, []), ...(input.blockedHashes || [])].filter((value) => typeof value === 'string'));
    if (mode !== 'off' && (blocked.has(canaryHash) || blocked.has(stableHash))) invalid('CANDIDATE_BLOCKED');
    if (catalogue && (stableHash !== hashFor(stableVersion) || canaryHash !== hashFor(canaryVersion))) invalid('INVALID_ROLLOUT_HASHES');
    try { requiredUsersPerArm({ baselineRate: input.baselineRate ?? existing.baseline_rate, mde: input.mde ?? existing.mde }); }
    catch { invalid('INVALID_AB_POLICY'); }
    run(`INSERT INTO rollout_policies(agent_id,experiment_id,mode,canary_weight_pct,stable_version,stable_hash,canary_version,canary_hash,whitelist_users_json,rollback_epoch,blocked_hashes_json,min_samples,max_error_rate,max_review_rate,max_p95_ms,max_avg_cost,currency,unit_adopted_value,min_users_per_arm,min_tasks_per_arm,baseline_rate,mde,window_start,window_end,updated_ms)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET experiment_id=excluded.experiment_id,mode=excluded.mode,canary_weight_pct=excluded.canary_weight_pct,stable_version=excluded.stable_version,stable_hash=excluded.stable_hash,canary_version=excluded.canary_version,canary_hash=excluded.canary_hash,whitelist_users_json=excluded.whitelist_users_json,blocked_hashes_json=excluded.blocked_hashes_json,min_samples=excluded.min_samples,max_error_rate=excluded.max_error_rate,max_review_rate=excluded.max_review_rate,max_p95_ms=excluded.max_p95_ms,max_avg_cost=excluded.max_avg_cost,currency=excluded.currency,unit_adopted_value=excluded.unit_adopted_value,min_users_per_arm=excluded.min_users_per_arm,min_tasks_per_arm=excluded.min_tasks_per_arm,baseline_rate=excluded.baseline_rate,mde=excluded.mde,window_start=excluded.window_start,window_end=excluded.window_end,updated_ms=excluded.updated_ms`,
      agentId, experimentId, mode, canaryWeightPct, stableVersion, stableHash, canaryVersion, canaryHash,
      JSON.stringify(whitelistUsers), existing.rollback_epoch, JSON.stringify([...blocked]), thresholds.minSamples, thresholds.maxErrorRate, thresholds.maxReviewRate, thresholds.maxP95Ms, thresholds.maxAvgCost,
      currency, input.unitAdoptedValue ?? existing.unit_adopted_value, input.minUsersPerArm ?? existing.min_users_per_arm, input.minTasksPerArm ?? existing.min_tasks_per_arm,
      input.baselineRate ?? existing.baseline_rate, input.mde ?? existing.mde, start, end, now());
    return policyView();
  }

  function rollback() {
    const row = rawPolicy();
    const blocked = new Set([...parse(row.blocked_hashes_json, []), ...(row.canary_hash ? [row.canary_hash] : [])]);
    if (!row.experiment_id && !row.stable_version) { run('UPDATE rollout_policies SET mode=?,canary_weight_pct=0,rollback_epoch=rollback_epoch+1,updated_ms=? WHERE agent_id=?', 'off', now(), agentId); }
    else run('UPDATE rollout_policies SET mode=?,canary_weight_pct=0,rollback_epoch=rollback_epoch+1,blocked_hashes_json=?,updated_ms=? WHERE agent_id=?', 'off', JSON.stringify([...blocked]), now(), agentId);
    return policyView();
  }

  function cohortTasks(row) {
    return all(`SELECT t.id,t.owner_id,t.agent_variant,t.agent_hash,t.status,t.is_shadow,t.created_ms,t.updated_ms,
      s.experiment_id AS session_experiment_id,s.is_whitelist,u.username FROM tasks t
      JOIN sessions s ON s.id=t.session_id JOIN users u ON u.id=t.owner_id WHERE s.experiment_id=? ORDER BY t.created_ms`, row.experiment_id)
      .filter((task) => !task.is_shadow && !/^eval_trial_/.test(task.username || ''));
  }
  function costOf(task) {
    const turns = all('SELECT result_json, elapsed_ms, trace_id FROM turns WHERE owner_id=? AND task_id=? ORDER BY created_ms,rowid', task.owner_id, task.id);
    let cost = 0, currency = null, allLive = turns.length > 0, priceKnown = turns.length > 0, elapsedMs = 0;
    for (const turn of turns) {
      elapsedMs += turn.elapsed_ms;
      const usage = parse(turn.result_json, {}).usage;
      if (!usage) { allLive = false; priceKnown = false; continue; }
      if (Number.isFinite(usage.estimatedCost)) cost += usage.estimatedCost; else priceKnown = false;
      if (usage.currency) {
        if (currency && currency !== usage.currency) priceKnown = false;
        currency = usage.currency;
      } else {
        priceKnown = false;
      }
      const isLive = usage.source === 'live' || usage.source === 'live-model';
      if (!isLive) allLive = false;
      if (usage.priceKnown === false || usage.priced === false || (isLive && usage.priceKnown !== true && usage.priced !== true)) {
        priceKnown = false;
      }
    }
    return { traceId: turns.at(-1)?.trace_id || null, cost, currency, source: allLive ? 'live' : 'fixture', priceKnown, elapsedMs };
  }
  const TRACKED = new Set(['completed', 'failed', 'needs-review']);
  // The watchdog always observes the trailing five minutes, even after
  // the A/B measurement window has closed. Only the exposed build counts.
  function safety({ since = 0, recovery = null } = {}) {
    const row = rawPolicy(), until = now(), start = Math.max(since, until - MONITOR_WINDOW);
    const version = recovery?.stableVersion ?? row.stable_version;
    const digest = recovery?.stableHash ?? row.stable_hash;
    const samples = all(`SELECT t.id, t.status, t.owner_id, t.updated_ms
      FROM tasks t JOIN sessions s ON s.id=t.session_id JOIN users u ON u.id=t.owner_id
      WHERE t.agent_hash=? AND t.agent_variant=? AND t.updated_ms BETWEEN ? AND ?
        AND t.is_shadow=0 AND s.is_whitelist=0 AND substr(u.username,1,11)!='eval_trial_'
        AND t.status IN ('completed','failed','needs-review','unconfirmed')
        AND t.created_ms >= ? AND (? IS NOT NULL OR s.experiment_id=?)
      ORDER BY t.updated_ms DESC,t.rowid DESC`, recovery ? digest : row.canary_hash,
      recovery ? version : row.canary_version, start, until, since, recovery ? 1 : null, row.experiment_id);
    const tasks = samples.map(t => {
      const usage = costOf(t);
      return { status: t.status === 'unconfirmed' ? 'needs-review' : t.status, elapsedMs: usage.elapsedMs, cost: usage.cost,
        currency: usage.currency, costSource: usage.source, priceKnown: usage.priceKnown, traceId: usage.traceId };
    });
    const limits = recovery || policyView(row);
    const guard = summarize(tasks, limits);
    const traces = tasks.filter(t => t.traceId).sort((a,b) =>
      Number(b.status !== 'completed') - Number(a.status !== 'completed') || b.cost - a.cost || b.elapsedMs - a.elapsedMs
    ).slice(0, 10).map(({ traceId, status, elapsedMs, priceKnown, cost, currency }) =>
      ({ traceId, status, elapsedMs, cost: priceKnown ? cost : null, currency }));
    return { ...guard, start, until, samples: tasks.length, traces, warning:lowVolumeWarning(tasks,limits.thresholds) };
  }

  function summarize(tasks, policy) {
    try {
      const report = summarizeGuardrails(tasks, { ...policy.thresholds, currency: policy.currency, includePartial: live });
      if (report.avgCost === null) return { status: 'unavailable', report, reasonCodes: ['GUARDRAIL_PROVENANCE_UNKNOWN'] };
      return { status: report.sufficient ? 'measured' : 'insufficient', report, reasonCodes: [] };
    } catch (error) {
      return { status: 'unavailable', report: null, reasonCodes: [error.code || 'GUARDRAIL_UNAVAILABLE'] };
    }
  }

  function guardrailReport() {
    const row = rawPolicy();
    if (!row.experiment_id) return { status: 'unavailable', report: null, reasonCodes: ['NO_ACTIVE_ROLLOUT'] };
    return safety();
  }

  function abCohort(tasks, row) {
    return tasks.filter(task => TRACKED.has(task.status) || task.status === 'cancelled')
      .map((task) => {
        const { cost, currency, source, priceKnown } = costOf(task);
        const adoption = q('SELECT distance, created_ms FROM artifact_adoptions WHERE owner_id=? AND task_id=? ORDER BY created_ms LIMIT 1', task.owner_id, task.id);
        const rating = q('SELECT rating FROM feedback WHERE owner_id=? AND task_id=? AND updated_ms<? ORDER BY step_index DESC LIMIT 1', task.owner_id, task.id, Date.parse(row.window_end));
        const adopted = Boolean(adoption);
        return { ownerId: task.owner_id, taskId: task.id, experimentId: task.session_experiment_id, variant: task.agent_variant, agentHash: task.agent_hash,
          createdAt: new Date(task.created_ms).toISOString(), finishedAt: new Date(task.updated_ms).toISOString(), status: task.status,
          currency: currency || row.currency, costSource: source, priceKnown, cost, adopted, adoptedAt: adoption ? new Date(adoption.created_ms).toISOString() : null,
          ratingUp: rating?.rating === 'up', editDistance: adoption?.distance ?? null };
      });
  }
  function abPolicy(row) {
    return { experimentId: row.experiment_id, stableVersion: row.stable_version, canaryVersion: row.canary_version, stableHash: row.stable_hash, canaryHash: row.canary_hash,
      windowStart: row.window_start, windowEnd: row.window_end, currency: row.currency, minUsersPerArm: row.min_users_per_arm, minTasksPerArm: row.min_tasks_per_arm,
      baselineRate: row.baseline_rate, mde: row.mde, unitValueKnown: true, unitValue: row.unit_adopted_value, rollbackEpoch: row.rollback_epoch, revision: 1 };
  }
  function abMetrics(guardrails = guardrailReport()) {
    const row = rows();
    if (!row?.experiment_id) return { status: 'unavailable', guardrails, evidence: null, reasonCodes: ['NO_ACTIVE_ROLLOUT'] };
    const policy = policyView(row), start = Date.parse(row.window_start), end = Date.parse(row.window_end);
    const cohort = cohortTasks(row).filter(task => !task.is_whitelist && task.created_ms >= start && task.created_ms < end);
    const split = inspectSplit(policy, cohort.map(task => ({
      ...task, assigned: task.agent_variant === (bucket(row.experiment_id, task.owner_id) < 50 ? row.canary_version : row.stable_version),
    })), now());
    const reasons = new Set(split.reasons);
    if (guardrails.status !== 'measured' || guardrails.report.breached) reasons.add('SAFETY_NOT_GREEN');
    if (!cohort.length) reasons.add('EMPTY_AB_COHORT');
    const pending = reasons.has('EXPERIMENT_WINDOW_NOT_FROZEN') || reasons.has('AB_SAMPLE_UNDERPOWERED');
    if (pending) return { status: 'insufficient', split, guardrails, evidence: null, reasonCodes: [...reasons] };
    try {
      const evidence = computeABEvidence(abPolicy(row), abCohort(cohort, row), { now: now() });
      // Descriptive metrics for manual cohorts must never authorize a rollout.
      const canPromote = evidence.canPromote && !reasons.size;
      return { status: 'measured', split, guardrails, evidence: { ...evidence, canPromote }, reasonCodes: [...reasons] };
    } catch (error) {
      reasons.add(error.code || 'AB_UNAVAILABLE');
      return { status: 'unavailable', split, guardrails, evidence: null, reasonCodes: [...reasons] };
    }
  }

  function simulate(input = {}) {
    if (!input || typeof input!=='object' || Array.isArray(input)) invalid('INVALID_SIMULATION');
    const { usersPerArm, tasksPerUser: defaultTasks } = defaults.simulation;
    const {stableUsers=usersPerArm,canaryUsers=usersPerArm,tasksPerUser=defaultTasks}=input;
    if (input.tasks!==undefined && (!Array.isArray(input.tasks)||input.tasks.length>10000)) invalid('INVALID_SIMULATION_SIZE');
    if (!input.tasks?.length) {
      if (![stableUsers,canaryUsers,tasksPerUser].every(v=>Number.isSafeInteger(v)&&v>0) ||
        (stableUsers+canaryUsers)*tasksPerUser>10000) invalid('INVALID_SIMULATION_SIZE');
      for (const rate of [input.stableAdoptionRate,input.canaryAdoptionRate]) {
        if (rate!==undefined && (!Number.isFinite(rate)||rate<0||rate>1)) invalid('INVALID_SIMULATION_RATE');
      }
    }
    const at = now();
    const row = rawPolicy();
    const policy = { experimentId: 'simulation', stableVersion: 'sim-stable', canaryVersion: 'sim-canary', stableHash: 'sim-stable-hash', canaryHash: 'sim-canary-hash',
      windowStart: new Date(at - 86400000).toISOString(), windowEnd: new Date(at - 1000).toISOString(), currency: row.currency,
      minUsersPerArm:row.min_users_per_arm, minTasksPerArm:row.min_tasks_per_arm,
      baselineRate:row.baseline_rate, mde:row.mde, unitValueKnown:row.unit_adopted_value>0, unitValue:row.unit_adopted_value, rollbackEpoch: 0, revision: 1, ...(input.policy || {}) };
    let tasks = Array.isArray(input.tasks) && input.tasks.length ? input.tasks : null;
    if (!tasks) {
      const cost = input.cost ?? defaults.simulation.cost;
      if (!Number.isFinite(cost) || cost<0) invalid('INVALID_SIMULATION_COST');
      const start = Date.parse(policy.windowStart), end = Date.parse(policy.windowEnd);
      tasks = [];
      for (const [arm, users, rate, offset] of [['stable', stableUsers, input.stableAdoptionRate ?? policy.baselineRate, 0], ['canary', canaryUsers, input.canaryAdoptionRate ?? policy.baselineRate, 1]]) {
        for (let i = 0; i < users; i++) for (let k = 0; k < tasksPerUser; k++) {
          const created = start + 3600000 + (offset * 1000) + i * 100 + k;
          const finished = created + 60000;
          const adopted = i < Math.round(rate * users);
          tasks.push({ ownerId: `sim-${arm}-${i}`, taskId: `sim-${arm}-${i}-${k}`, experimentId: policy.experimentId,
            variant: arm === 'stable' ? policy.stableVersion : policy.canaryVersion, agentHash: arm === 'stable' ? policy.stableHash : policy.canaryHash, createdAt: new Date(created).toISOString(), finishedAt: new Date(finished).toISOString(),
            status: 'completed', currency: policy.currency, costSource: 'fixture', priceKnown: true, cost, adopted, adoptedAt: adopted ? new Date(finished + 1000).toISOString() : null, ratingUp: adopted, editDistance: null });
        }
      }
      if (tasks.some((task) => Date.parse(task.adoptedAt || task.finishedAt) >= end)) invalid('SIMULATION_WINDOW_TOO_NARROW');
    }
    try { return { status: 'measured', guardrails: { status: 'simulation', report: null, reasonCodes: ['SIMULATED_COHORT'] }, evidence: computeABEvidence(policy, tasks, { now: at, allowFixtures: true }), reasonCodes: [] }; }
    catch (error) { return { status: error.code === 'AB_SAMPLE_UNDERPOWERED' ? 'insufficient' : 'unavailable', guardrails: { status: 'simulation', report: null, reasonCodes: ['SIMULATED_COHORT'] }, evidence: null, reasonCodes: [error.code || 'AB_UNAVAILABLE'] }; }
  }

  function cohortSummary(row = rawPolicy()) {
    if (!row.experiment_id) return { stable: 0, canary: 0, whitelistExcluded: 0 };
    const tasks = cohortTasks(row);
    return { stable: tasks.filter((task) => !task.is_whitelist && task.agent_variant === row.stable_version).length,
      canary: tasks.filter((task) => !task.is_whitelist && task.agent_variant === row.canary_version).length,
      whitelistExcluded: tasks.filter((task) => task.is_whitelist).length };
  }

  const pendingShadows = new Set();
  let engineClosed = false;

  function shadowSummary(row = rawPolicy()) {
    if (!row.experiment_id) return { total: 0, completed: 0, live: 0, failed: 0, lastErrorCode: null };
    const stats = q(
      `SELECT COUNT(*) AS total,
        SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed,
        SUM(live) AS live,
        SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed
      FROM shadow_runs WHERE experiment_id=?`,
      row.experiment_id,
    );
    const lastError = q(
      "SELECT error_code FROM shadow_runs WHERE experiment_id=? AND status='failed' ORDER BY created_ms DESC, rowid DESC LIMIT 1",
      row.experiment_id,
    );
    return {
      total: stats?.total || 0,
      live: stats?.live || 0,
      completed: stats?.completed || 0,
      failed: stats?.failed || 0,
      lastErrorCode: lastError?.error_code || null,
    };
  }

  function recordShadowRun(entry) {
    if (engineClosed) return;
    try {
      run(
        `INSERT INTO shadow_runs(id,experiment_id,canary_version,canary_hash,source_task_id,status,elapsed_ms,error_code,created_ms,live)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        entry.id, entry.experimentId, entry.canaryVersion, entry.canaryHash, entry.sourceTaskId,
        entry.status, entry.elapsedMs, entry.errorCode, entry.createdMs, entry.live ? 1 : 0,
      );
    } catch {}
  }

  async function runShadow({ prompt, ownerId, taskId = null, attachments = [], activeOwners = 0, revision = '' }) {
    const row = rows();
    if (engineClosed || !row || row.mode !== 'shadow' || !row.canary_version || activeOwners >= 4) return null;
    const descriptor = catalogue?.variants?.[row.canary_version];
    const step = descriptor?.steps?.[0]?.id || provider.workflow?.steps?.[0]?.id || DEFAULT_WORKFLOW_STEPS[0].id;
    const sourceTaskId = taskId || randomUUID();
    const shadowOwnerId = `shadow:${ownerId}`;
    const shadowThreadId = `shadow-thread-${sourceTaskId}`;
    const shadowTaskId = `shadow-task-${sourceTaskId}`;
    const runId = randomUUID();
    const started = now();
    const task = (async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-shadow-'));
      try {
        const stagedAttachments = [];
        for (const attachment of Array.isArray(attachments) ? attachments : []) {
          if (!attachment || typeof attachment.path !== 'string' || typeof attachment.content !== 'string') continue;
          const normalizedPath = attachment.path.replace(/^\/+/, '');
          if (!/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/i.test(normalizedPath)) continue;
          const target = path.join(dir, normalizedPath);
          await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
          await writeFile(target, attachment.content, { mode: 0o440, flag: 'wx' });
          stagedAttachments.push({
            path: normalizedPath,
            content: attachment.content,
            sha256: attachment.sha256 || hash(attachment.content),
          });
        }
        if (dispatchBlock({ agent_hash: row.canary_hash }) || rows()?.mode !== 'shadow') throw new Error('SHADOW_CANCELLED');
        const result = await provider.generate({
          prompt,
          step,
          revision,
          attachments: stagedAttachments,
          ownerId: shadowOwnerId,
          threadId: shadowThreadId,
          taskId: shadowTaskId,
          variant: row.canary_version,
          expectedDescriptorHash: row.canary_hash,
          isShadow: true,
          isolateDir: dir,
        });
        if (!result || typeof result.text !== 'string' || !result.text.trim()) throw new Error('SHADOW_EMPTY_RESULT');
        const elapsedMs = Math.max(0, Math.round(now() - started));
        recordShadowRun({
          live: ['live', 'live-model'].includes(result.usage?.source) && result.agentHash === row.canary_hash,
          id: runId,
          experimentId: row.experiment_id,
          canaryVersion: row.canary_version,
          canaryHash: row.canary_hash,
          sourceTaskId,
          status: 'completed',
          elapsedMs,
          errorCode: null,
          createdMs: now(),
        });
        return { id: runId, status: 'completed', elapsedMs, result };
      } catch (error) {
        const elapsedMs = Math.max(0, Math.round(now() - started));
        const errorCode = typeof error?.code === 'string' && error.code ? error.code : (error?.name || 'SHADOW_RUN_FAILED');
        recordShadowRun({
          id: runId,
          experimentId: row.experiment_id,
          canaryVersion: row.canary_version,
          canaryHash: row.canary_hash,
          sourceTaskId,
          status: 'failed',
          elapsedMs,
          errorCode,
          createdMs: now(),
        });
        return { id: runId, status: 'failed', elapsedMs, errorCode };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    })();
    pendingShadows.add(task);
    try { return await task; }
    finally { pendingShadows.delete(task); }
  }

  async function close() {
    engineClosed = true;
    await Promise.allSettled([...pendingShadows]);
  }

  return { agentId, live, fixture, versions, policy: () => policyView(), configure, rollback, resolveSession, dispatchBlock, guardrailReport, safety, abMetrics, simulate, cohortSummary, shadowSummary, runShadow, close };
}
