import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fail, identifier, sha256, snapshotJson, validatePolicy, number } from './contracts.mjs';

export async function migratePostgres(pool) {
  const migrations = await Promise.all(['001-foundation.sql', '002-outbox.sql', '003-accounting-completeness.sql'].map(async (name, i) => {
    const sql = await readFile(new URL(`migrations/${name}`, import.meta.url), 'utf8');
    return { version: i + 1, name, sql, checksum: sha256(sql) };
  }));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: role } = await client.query('SELECT rolsuper FROM pg_roles WHERE rolname=current_user');
    if (!role[0]?.rolsuper) fail('MIGRATION_ADMIN_REQUIRED', 403);
    await client.query("SET LOCAL app.maintenance='on'; SELECT pg_advisory_xact_lock(hashtext('eval_trace_migrations'))");
    await client.query('CREATE SCHEMA IF NOT EXISTS eval_trace; CREATE TABLE IF NOT EXISTS eval_trace.migrations(version integer PRIMARY KEY,name text NOT NULL,checksum text NOT NULL)');
    const { rows } = await client.query('SELECT * FROM eval_trace.migrations ORDER BY version');
    if (rows.length > migrations.length || rows.some((row, i) => row.version !== migrations[i]?.version || row.name !== migrations[i]?.name || row.checksum !== migrations[i]?.checksum)) fail('MIGRATION_CHECKSUM_MISMATCH');
    for (const migration of migrations.slice(rows.length)) { await client.query(migration.sql); await client.query('INSERT INTO eval_trace.migrations VALUES($1,$2,$3)', [migration.version, migration.name, migration.checksum]); }
    await client.query('COMMIT');
    return { migrations: migrations.length, applied: migrations.length - rows.length };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
}
export function openPostgres(url) {
  if (!url) fail('DATABASE_CONFIGURATION_REQUIRED', 400);
  const pool = new (require('pg').Pool)({ connectionString: url, max: 8, connectionTimeoutMillis: 3000, query_timeout: 10000, statement_timeout: 8000, idle_in_transaction_session_timeout: 15000 });
  pool.on('error', () => {});
  return pool;
}
function policyRow(row) { return row ? { ...row.policy, revision: Number(row.revision), rollbackEpoch: Number(row.rollback_epoch) } : null; }
export class PostgresStore {
  constructor({ pool, instanceId, nodeId, shardEpoch, controlEpoch, role = null }) {
    if (!['node-a', 'node-b', 'node-c'].includes(nodeId)) fail('INVALID_NODE', 400);
    Object.assign(this, { pool, instanceId, nodeId, shardEpoch, controlEpoch, role });
    if (role && role !== `eval_trace_${nodeId.replace('-', '_')}`) fail('INVALID_NODE_ROLE', 400);
    this.role = role || `eval_trace_${nodeId.replace('-', '_')}`;
  }
  async transaction(ownerId, operation, { serializable = false, control = false } = {}) {
    const client = await this.pool.connect();
    try {
      await client.query(serializable ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN');
      if (this.role) await client.query(`SET LOCAL ROLE ${this.role}`); // role is a fixed validated identifier.
      await client.query("SELECT set_config('app.node',$1,true),set_config('app.control_epoch',$2,true),set_config('app.owner_id',$3,true),set_config('app.shard_epoch',$4,true)", [this.nodeId, String(this.controlEpoch), ownerId || '', String(ownerId ? typeof this.shardEpoch === 'function' ? await this.shardEpoch(ownerId) : this.shardEpoch : 0)]);
      const result = await operation(client);
      await client.query('COMMIT'); return result;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  }
  async withControlLease(operation){return this.transaction(null,async client=>{const mapping=(await client.query('SELECT * FROM eval_trace.lock_control_mapping($1)',[this.instanceId])).rows[0];if(!mapping || mapping.node_id!==this.nodeId || String(mapping.epoch)!==String(this.controlEpoch))fail('CONTROL_LEASE_REQUIRED',503);return operation();},{control:true});}
  async verify() {
    const { rows } = await this.pool.query('SELECT rolsuper,rolcreatedb,rolcreaterole,pg_has_role(session_user,$1,\'MEMBER\') AS member FROM pg_roles WHERE rolname=session_user', [this.role || `eval_trace_${this.nodeId.replace('-', '_')}`]);
    if (!rows[0] || rows[0].rolsuper || rows[0].rolcreatedb || rows[0].rolcreaterole || !rows[0].member) fail('DATABASE_RUNTIME_ROLE_UNSAFE', 503);
    const actual = (await this.transaction(null,client=>client.query('SELECT * FROM eval_trace.migrations ORDER BY version'))).rows;
    const names = ['001-foundation.sql', '002-outbox.sql', '003-accounting-completeness.sql'];
    if (actual.length !== names.length) fail('DATABASE_MIGRATION_REQUIRED', 503);
    for (let i = 0; i < names.length; i++) if (actual[i].version !== i + 1 || actual[i].checksum !== sha256(await readFile(new URL(`migrations/${names[i]}`, import.meta.url), 'utf8'))) fail('MIGRATION_CHECKSUM_MISMATCH', 503);
    return { mode: 'postgres-fenced', migrations: names.length };
  }
  async recordSession(ownerId, session) {
    identifier(session.id); return this.transaction(ownerId, (c) => c.query('INSERT INTO eval_trace.sessions(instance_id,owner_id,id,name) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [this.instanceId, ownerId, session.id, session.name || '']));
  }
  async recordTask(ownerId, task) {
    identifier(task.taskId); identifier(task.threadId); number(task.cost ?? 0);
    return this.transaction(ownerId, async (c) => {
      const old = (await c.query('SELECT * FROM eval_trace.tasks WHERE instance_id=$1 AND owner_id=$2 AND id=$3 FOR UPDATE', [this.instanceId, ownerId, task.taskId])).rows[0];
      if (old && (old.thread_id !== task.threadId || old.agent_hash !== task.agentHash || old.variant !== task.variant || old.experiment_id !== (task.experimentId || null))) fail('TASK_BINDING_IMMUTABLE');
      return c.query(`INSERT INTO eval_trace.tasks(instance_id,owner_id,id,thread_id,agent_hash,variant,experiment_id,status,is_seed,is_shadow,is_eval,created_at,finished_at,elapsed_ms,revise_count,contract_passed,accounting_complete)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT(instance_id,owner_id,id) DO UPDATE SET status=excluded.status,finished_at=excluded.finished_at,elapsed_ms=excluded.elapsed_ms,revise_count=excluded.revise_count,contract_passed=excluded.contract_passed,accounting_complete=excluded.accounting_complete`,
      [this.instanceId, ownerId, task.taskId, task.threadId, task.agentHash, task.variant, task.experimentId || null, task.status, !!task.isSeed, !!task.isShadow, !!task.isEval, task.createdAt, task.finishedAt || null, task.elapsedMs || 0, task.reviseCount || 0, task.contractPassed ?? null,task.accountingComplete===true]);
    });
  }
  async recordTurn(ownerId, turn) {
    snapshotJson(turn.snapshot);
    return this.transaction(ownerId, (c) => c.query('INSERT INTO eval_trace.turns(instance_id,owner_id,id,task_id,step_index,trace_id,snapshot,elapsed_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING', [this.instanceId, ownerId, turn.id, turn.taskId, turn.stepIndex, turn.traceId, turn.snapshot, turn.elapsedMs]));
  }
  async recordUsage(ownerId, usage) {
    number(usage.cost, { max: 999999 });
    if (usage.source === 'live' && usage.priceKnown !== true) fail('PRICE_UNKNOWN', 400);
    return this.transaction(ownerId, (c) => c.query('INSERT INTO eval_trace.usage(instance_id,owner_id,id,task_id,cost,currency,source,is_shadow,price_known) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING', [this.instanceId, ownerId, usage.id || randomUUID(), usage.taskId, usage.cost, usage.currency, usage.source, !!usage.isShadow, usage.priceKnown === true]));
  }
  async recordEvent(ownerId, event) {
    return this.transaction(ownerId, (c) => c.query(`INSERT INTO eval_trace.adoption_events(instance_id,owner_id,task_id,event_key,event_type,created_at,edit_distance) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(instance_id,owner_id,task_id,event_key) DO UPDATE SET event_type=excluded.event_type,created_at=excluded.created_at,edit_distance=excluded.edit_distance`, [this.instanceId, ownerId, event.taskId, event.key, event.type, event.createdAt || new Date().toISOString(), event.editDistance ?? null]));
  }
  async recordWorkspaceFact(ownerId, fact) {
    if (!/^(inputs|drafts|outputs)\//.test(fact.path || '') || fact.path.includes('\\') || fact.path.split('/').some((segment) => !segment || segment === '.' || segment === '..') || !/^[a-f0-9]{64}$/.test(fact.sha256 || '')) fail('WORKSPACE_FACT_INVALID', 400);
    number(fact.size, { integer: true });
    return this.transaction(ownerId, (c) => c.query('INSERT INTO eval_trace.workspace_facts(instance_id,owner_id,path,sha256,size) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [this.instanceId, ownerId, fact.path, fact.sha256, fact.size]));
  }
  async enqueue(ownerId, item) {
    snapshotJson(item.snapshot); number(item.stepIndex, { integer: true });
    const idempotencyKey = sha256(JSON.stringify([this.instanceId, ownerId, item.threadId, item.taskId, item.stepIndex, item.queueId]));
    return this.transaction(ownerId, async (c) => {
      const { rows } = await c.query(`INSERT INTO eval_trace.cluster_outbox(instance_id,owner_id,id,thread_id,task_id,step_index,queue_id,trace_id,snapshot,idempotency_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(instance_id,owner_id,thread_id,task_id,step_index,queue_id) DO NOTHING RETURNING *`, [this.instanceId, ownerId, randomUUID(), item.threadId, item.taskId, item.stepIndex, item.queueId, item.traceId, item.snapshot, idempotencyKey]);
      return rows[0] ? outboxRow(rows[0]) : null;
    });
  }
  async claim(ownerId, { now = Date.now(), leaseMs = 30000 } = {}) {
    number(leaseMs, { min: 100, max: 300000, integer: true });
    return this.transaction(ownerId, async (c) => {
      const { rows } = await c.query(`UPDATE eval_trace.cluster_outbox SET status='running',claim_token=$3,lease_until=$4,attempts=attempts+1
        WHERE (instance_id,owner_id,id)=(SELECT instance_id,owner_id,id FROM eval_trace.cluster_outbox
          WHERE instance_id=$1 AND owner_id=$2 AND next_attempt<=$5 AND (status='queued' OR (status='running' AND lease_until<=$5))
          ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`, [this.instanceId, ownerId, randomUUID(), new Date(now + leaseMs), new Date(now)]);
      return rows[0] ? outboxRow(rows[0]) : null;
    });
  }
  async ack(ownerId, item, { hydrated = false, now = Date.now() } = {}) {
    return this.transaction(ownerId, async (c) => {
      const { rowCount } = await c.query("UPDATE eval_trace.cluster_outbox SET status='completed',hydrated=hydrated OR $5,completed_at=$6,claim_token=NULL,lease_until=NULL WHERE instance_id=$1 AND owner_id=$2 AND id=$3 AND claim_token=$4 AND status='running' AND lease_until>$6", [this.instanceId, ownerId, item.id, item.claimToken, hydrated, new Date(now)]);
      if (rowCount !== 1) fail('OUTBOX_LEASE_LOST'); return true;
    });
  }
  async retry(ownerId, item, { code, permanent = false, hydrated = false, now = Date.now() }) {
    const terminal = permanent || item.attempts >= 10;
    return this.transaction(ownerId, async (c) => {
      const { rowCount } = await c.query("UPDATE eval_trace.cluster_outbox SET status=$5,last_code=$6,next_attempt=$7,hydrated=hydrated OR $9,claim_token=NULL,lease_until=NULL WHERE instance_id=$1 AND owner_id=$2 AND id=$3 AND claim_token=$4 AND status='running' AND lease_until>$8", [this.instanceId, ownerId, item.id, item.claimToken, terminal ? 'dead' : 'queued', /^[A-Z0-9_]{1,80}$/.test(code) ? code : 'DELIVERY_FAILED', new Date(now + Math.min(60000, 1000 * 2 ** Math.min(item.attempts, 6))), new Date(now), hydrated]);
      if (rowCount !== 1) fail('OUTBOX_LEASE_LOST'); return { terminal };
    });
  }
  async outbox(ownerId) { return this.transaction(ownerId, async (c) => (await c.query('SELECT * FROM eval_trace.cluster_outbox WHERE instance_id=$1 AND owner_id=$2 ORDER BY created_at', [this.instanceId, ownerId])).rows.map(outboxRow)); }
  async setPolicy(policy) {
    validatePolicy(policy);
    return this.transaction(null, async (c) => {
      const { rows } = await c.query(`INSERT INTO eval_trace.rollout_policies(instance_id,agent_id,policy,rollback_epoch,revision) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(instance_id,agent_id) DO UPDATE SET policy=excluded.policy,revision=eval_trace.rollout_policies.revision+1
        WHERE eval_trace.rollout_policies.rollback_epoch=excluded.rollback_epoch RETURNING *`, [this.instanceId, policy.agentId, policy, policy.rollbackEpoch, policy.revision]);
      if (!rows[0]) fail('ROLLOUT_EPOCH_CONFLICT'); return policyRow(rows[0]);
    });
  }
  async loadPolicy(agentId) { return this.transaction(null, async (c) => policyRow((await c.query('SELECT * FROM eval_trace.rollout_policies WHERE instance_id=$1 AND agent_id=$2', [this.instanceId, agentId])).rows[0])); }
  async rollback({ id, agentId, actorId, reason }) {
    return this.transaction(null, async (c) => {
      const row = (await c.query('SELECT * FROM eval_trace.rollout_policies WHERE instance_id=$1 AND agent_id=$2 FOR UPDATE', [this.instanceId, agentId])).rows[0];
      if (!row) fail('ROLLOUT_POLICY_MISSING');
      const inserted = await c.query('INSERT INTO eval_trace.rollout_operations(instance_id,id,agent_id,actor_id,reason) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id', [this.instanceId, id, agentId, actorId, reason]);
      if (!inserted.rowCount) return policyRow(row);
      const policy = policyRow(row); policy.mode = 'off'; policy.weight = 0; policy.blockedHashes = [...new Set([...policy.blockedHashes, policy.canaryHash])];
      const { rows } = await c.query('UPDATE eval_trace.rollout_policies SET policy=$3,rollback_epoch=rollback_epoch+1,revision=revision+1 WHERE instance_id=$1 AND agent_id=$2 RETURNING *', [this.instanceId, agentId, policy]);
      return policyRow(rows[0]);
    });
  }
  async cohort(agentId) { return this.transaction(null, async (c) => { const policy = policyRow((await c.query('SELECT * FROM eval_trace.rollout_policies WHERE instance_id=$1 AND agent_id=$2', [this.instanceId, agentId])).rows[0]); if (!policy) fail('ROLLOUT_POLICY_MISSING'); return this.cohortIn(c, policy); }); }
  async cohortIn(c, policy) {
    // Aggregate each table by task before joining; multiple turns/events never multiply usage.
    const { rows } = await c.query(`WITH costs AS (SELECT owner_id,task_id,SUM(cost)::float8 AS cost,BOOL_AND(price_known) AS price_known,COUNT(DISTINCT currency) AS currencies,MIN(currency) AS currency,COUNT(DISTINCT source) AS sources,MIN(source) AS source FROM eval_trace.usage WHERE instance_id=$1 GROUP BY owner_id,task_id),
      events AS (SELECT owner_id,task_id,BOOL_OR(event_type='artifact_adopted') AS adopted,BOOL_OR(event_type='rating_up') AS rating_up FROM eval_trace.adoption_events WHERE instance_id=$1 AND created_at<$4 GROUP BY owner_id,task_id),
      adopted AS (SELECT DISTINCT ON(owner_id,task_id) owner_id,task_id,created_at,edit_distance FROM eval_trace.adoption_events WHERE instance_id=$1 AND event_type='artifact_adopted' AND created_at<$4 ORDER BY owner_id,task_id,created_at DESC)
      SELECT t.*,co.cost,co.price_known,co.currency,co.source,co.currencies,co.sources,COALESCE(e.adopted,false) AS adopted,COALESCE(e.rating_up,false) AS rating_up,a.created_at AS adopted_at,a.edit_distance
      FROM eval_trace.tasks t LEFT JOIN costs co ON co.owner_id=t.owner_id AND co.task_id=t.id LEFT JOIN events e ON e.owner_id=t.owner_id AND e.task_id=t.id LEFT JOIN adopted a ON a.owner_id=t.owner_id AND a.task_id=t.id
      WHERE t.instance_id=$1 AND t.experiment_id=$2 AND t.created_at>=$3 AND t.created_at<$4 ORDER BY t.owner_id,t.id`, [this.instanceId, policy.experimentId, policy.windowStart, policy.windowEnd || new Date()]);
    return rows.map((row) => ({ taskId: row.id, ownerId: row.owner_id, variant: row.variant, agentHash: row.agent_hash, experimentId: row.experiment_id, status: row.status, contractPassed: row.contract_passed, elapsedMs: row.elapsed_ms, reviseCount: row.revise_count, createdAt: row.created_at.toISOString(), finishedAt: row.finished_at?.toISOString(), isSeed: row.is_seed, isShadow: row.is_shadow, isEval: row.is_eval, cost: row.cost, accountingComplete:row.accounting_complete===true,priceKnown: row.accounting_complete===true && row.price_known === true, currency: Number(row.currencies) === 1 ? row.currency : null, costSource: Number(row.sources) === 1 ? row.source : null, adopted: row.adopted, adoptedAt: row.adopted_at?.toISOString(), ratingUp: row.rating_up, editDistance: row.edit_distance === null ? null : Number(row.edit_distance) }));
  }
  async promoteAtomic(agentId, decide) {
    return this.transaction(null, async (c) => {
      const row = (await c.query('SELECT * FROM eval_trace.rollout_policies WHERE instance_id=$1 AND agent_id=$2 FOR UPDATE', [this.instanceId, agentId])).rows[0];
      if (!row) fail('ROLLOUT_POLICY_MISSING');
      const policy = policyRow(row), result = decide(policy, await this.cohortIn(c, policy));
      const updated = { ...policy, mode: 'full', weight: 100 };
      const { rows } = await c.query('UPDATE eval_trace.rollout_policies SET policy=$3,revision=revision+1 WHERE instance_id=$1 AND agent_id=$2 AND rollback_epoch=$4 AND revision=$5 RETURNING *', [this.instanceId, agentId, updated, policy.rollbackEpoch, policy.revision]);
      if (!rows[0]) fail('ROLLOUT_EPOCH_CONFLICT');
      await c.query('INSERT INTO eval_trace.rollout_operations(instance_id,id,agent_id,actor_id,reason) VALUES($1,$2,$3,$4,$5)', [this.instanceId, randomUUID(), agentId, result.actorId, `promote:${result.report.digest}`]);
      return { policy: policyRow(rows[0]), report: result.report };
    }, { serializable: true, control: true });
  }
  async audit() { return this.transaction(null, async (c) => (await c.query('SELECT id,agent_id,actor_id,reason,created_at FROM eval_trace.rollout_operations WHERE instance_id=$1 ORDER BY created_at', [this.instanceId])).rows); }
  async budgetUsage(ownerId) {
    return this.transaction(ownerId, async (c) => { const { rows } = await c.query('SELECT currency,COUNT(*)::int AS requests,SUM(cost)::float8 AS cost FROM eval_trace.usage WHERE instance_id=$1 AND owner_id=$2 AND NOT is_shadow GROUP BY currency', [this.instanceId, ownerId]); return { requests: rows.reduce((sum, row) => sum + row.requests, 0), byCurrency: Object.fromEntries(rows.map((row) => [row.currency, row.cost])), mode: 'postgres-fenced' }; });
  }
  async changePolicyAtomic(agentId, update) {
    return this.transaction(null, async (c) => {
      const row = (await c.query('SELECT * FROM eval_trace.rollout_policies WHERE instance_id=$1 AND agent_id=$2 FOR UPDATE', [this.instanceId, agentId])).rows[0];
      if (!row) fail('ROLLOUT_POLICY_MISSING');
      const policy = policyRow(row), next = validatePolicy(update(policy, await this.cohortIn(c, policy)));
      if (next.rollbackEpoch !== policy.rollbackEpoch) fail('ROLLOUT_EPOCH_CONFLICT');
      const { rows } = await c.query('UPDATE eval_trace.rollout_policies SET policy=$3,revision=revision+1 WHERE instance_id=$1 AND agent_id=$2 AND rollback_epoch=$4 AND revision=$5 RETURNING *', [this.instanceId, agentId, next, policy.rollbackEpoch, policy.revision]);
      if (!rows[0]) fail('ROLLOUT_EPOCH_CONFLICT'); return policyRow(rows[0]);
    }, { serializable: true, control: true });
  }
}
function outboxRow(row) { return { id: row.id, ownerId: row.owner_id, threadId: row.thread_id, taskId: row.task_id, stepIndex: row.step_index, queueId: row.queue_id, traceId: row.trace_id, snapshot: row.snapshot, idempotencyKey: row.idempotency_key, status: row.status, attempts: row.attempts, claimToken: row.claim_token, leaseUntil: row.lease_until?.getTime(), hydrated: row.hydrated, lastCode: row.last_code, nextAttempt: row.next_attempt.getTime() }; }
