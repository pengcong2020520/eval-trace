import defaults from '../eval/defaults.json' with { type: 'json' };
import { decode, hash, json, paging, parse, reject, requireValue } from './contracts.mjs';
import { prepareRequest } from './request-store.mjs';
import { normalize } from './telemetry.mjs';
import { transaction } from './sql.mjs';

const preview = value => String(typeof value === 'string' ? value : json(value) ?? '').slice(0, 1000);
const spanFields = [
  'trace_id','span_id','parent_span_id','name','kind','status','status_message','start_ms','end_ms','elapsed_ms',
  'ttft_ms','decode_ms','input_tokens','cached_input_tokens','output_tokens','reasoning_tokens','payload_bytes',
  'fed_bytes','truncated','input_json','output_json','attributes_json','links_json','model','cost_amount','cost_currency','cost_source','trace_status','error_code',
];
const spanSql = `INSERT INTO spans(${spanFields}) VALUES(${spanFields.map(() => '?')})
  ON CONFLICT(trace_id,span_id) DO UPDATE SET ${spanFields.slice(2).map(f => f + '=excluded.' + f)}`;
const totals = ['input_tokens','cached_input_tokens','output_tokens','reasoning_tokens','cost_amount'];
const usableTime = `start_ms IS NOT NULL AND coalesce(json_extract(attributes_json,'$."timing.unavailable"'),0)=0`;
const aggregation = `SELECT min(CASE WHEN ${usableTime} THEN start_ms END) AS started,
  max(CASE WHEN ${usableTime} THEN end_ms END) AS ended, count(*) AS n,
  max(status='ERROR') AS failed, max(payload_bytes) AS bytes, max(truncated) AS clipped,
  min(CASE WHEN parent_span_id IS NULL THEN span_id END) AS root_id,
  min(CASE WHEN kind='generation' AND ttft_ms>=0 AND (elapsed_ms IS NULL OR ttft_ms<=elapsed_ms)
    AND coalesce(json_extract(attributes_json,'$."timing.unavailable"'),0)=0 THEN start_ms+ttft_ms END) AS first_token_at,
  group_concat(DISTINCT CASE WHEN kind='tool' THEN name END) AS tools,
  count(DISTINCT CASE WHEN cost_amount IS NOT NULL THEN coalesce(cost_currency,'unknown') END) AS currencies,
  max(cost_currency) AS currency, max(cost_source) AS pricing,
  ${totals.map(field => `coalesce(sum(CASE WHEN parent_span_id IS NOT NULL THEN CAST(${field} AS REAL) END),sum(CAST(${field} AS REAL))) AS ${field}`)}
  FROM spans WHERE trace_id=?`;

// One trace stub per batch. Retries replace a span and its own external scores.
// Always aggregate from durable unique spans, never from delivery counts.
export function storeSpans(db, records, { ownerId, source, provenance, now = Date.now(), experimentId = null, itemId = null, trialIndex = null }) {
  const groups = new Map(), received = new Map();
  for (const span of records) {
    if (!groups.has(span.traceId)) groups.set(span.traceId, new Map());
    received.set(span.traceId,(received.get(span.traceId)??0)+1);
    groups.get(span.traceId).set(span.spanId, span);
  }
  const upsert = db.prepare(spanSql);
  const aggregates = db.prepare(aggregation);
  const removeScores = db.prepare("DELETE FROM scores WHERE trace_id=? AND target_type='span' AND target_id=? AND source='telemetry'");
  const addScore = db.prepare(`INSERT INTO scores(id,target_type,target_id,trace_id,name,value,label,explanation,source,created_ms)
    VALUES(?,'span',?,?,?,?,?,?,'telemetry',?)`);
  for (const [traceId, batch] of groups) {
    const sealed = prepareRequest(db,[...batch.values()],{ownerId,source},received.get(traceId));
    if (sealed?.duplicate) continue;
    const first = batch.values().next().value;
    db.prepare(`INSERT INTO traces(trace_id,name,owner_id,source,provenance,start_ms,status,created_ms,experiment_id,dataset_item_id,trial_index)
      VALUES(?,?,?,?,?,?,'waiting',?,?,?,?) ON CONFLICT(trace_id) DO NOTHING`)
      .run(traceId, first.name, ownerId, source, provenance, first.startMs ?? now, now, experimentId, itemId, trialIndex);
    const previous = db.prepare('SELECT * FROM traces WHERE trace_id=?').get(traceId);
    if (previous.owner_id !== ownerId || previous.source !== source || previous.experiment_id !== experimentId) reject(409,'TRACE_ID_CONFLICT');
    for (const s of batch.values()) {
      upsert.run(traceId, s.spanId, s.parentSpanId, s.name, s.kind, s.status, s.statusMessage, s.startMs, s.endMs,
        s.elapsedMs, s.ttftMs, s.decodeMs, s.inputTokens, s.cachedInputTokens, s.outputTokens, s.reasoningTokens,
        s.bytes, s.fedBytes, s.truncated, json(s.input), json(s.output), json(s.attributes), json(s.links),
        s.model, s.costAmount, s.costCurrency, s.costSource, s.traceStatus, s.errorCode);
      removeScores.run(traceId, s.spanId);
      s.scores.forEach((score, i) => addScore.run(hash(json([traceId,s.spanId,i])), s.spanId, traceId,
        score.name, score.value, score.label, score.explanation, now));
    }
    const a = aggregates.get(traceId);
    if (a.n > 4096) reject(413,'TOO_MANY_SPANS');
    const root = batch.get(a.root_id);
    const meta = root ?? (previous.span_count ? {} : first);
    const best = db.prepare(`SELECT model FROM spans WHERE trace_id=? AND model IS NOT NULL
      ORDER BY kind='generation' DESC,start_ms,span_id LIMIT 1`).get(traceId);
    const savedRoot = a.root_id && db.prepare('SELECT trace_status,error_code,ttft_ms,elapsed_ms FROM spans WHERE trace_id=? AND span_id=?').get(traceId,a.root_id);
    const state = a.failed ? 'error' : !savedRoot ? 'waiting' : savedRoot.trace_status ?? 'ok';
    const input = root ? root.input : parse(previous.input_json);
    const output = root ? root.output : parse(previous.output_json);
    const errorCode = a.failed ? (db.prepare("SELECT coalesce(error_code,status_message) AS reason FROM spans WHERE trace_id=? AND status='ERROR' ORDER BY start_ms LIMIT 1")
      .get(traceId)?.reason || 'SPAN_ERROR') : null;
    db.prepare(`UPDATE traces SET name=?,session_id=?,parent_trace_id=?,environment=?,agent_id=?,agent_version=?,agent_hash=?,model=?,
      status=?,error_code=?,input_preview=?,output_preview=?,tool_names=?,input_json=?,output_json=?,metadata_json=?,tags_json=?,
      start_ms=?,end_ms=?,elapsed_ms=?,queue_wait_ms=?,ttft_ms=?,input_tokens=?,cached_input_tokens=?,output_tokens=?,
      reasoning_tokens=?,cost_amount=?,cost_currency=?,cost_source=?,span_count=?,has_bloat=?,truncated=? WHERE trace_id=?`)
      .run(root?.name ?? previous.name, meta.sessionId ?? previous.session_id, meta.parentTraceId ?? previous.parent_trace_id,
        meta.environment ?? previous.environment, meta.agentId ?? previous.agent_id, meta.agentVersion ?? previous.agent_version,
        meta.agentHash ?? previous.agent_hash, best?.model ?? null, state, savedRoot?.error_code ?? errorCode,
        preview(input ?? ''), preview(output ?? ''), a.tools || '', json(input), json(output),
        meta.metadata ? json(meta.metadata) : previous.metadata_json, meta.tags ? json(meta.tags) : previous.tags_json,
        a.started ?? previous.created_ms, a.ended, savedRoot?.elapsed_ms ?? (a.ended == null ? null : a.ended-a.started),
        meta.queueWaitMs ?? previous.queue_wait_ms,
        savedRoot?.ttft_ms ?? (a.first_token_at==null ? null : a.first_token_at-a.started),
        a.input_tokens, a.cached_input_tokens, a.output_tokens, a.reasoning_tokens, a.currencies > 1 ? null : a.cost_amount,
        a.currencies === 1 ? a.currency : null, a.currencies === 1 ? a.pricing : null, a.n, Number(a.bytes > defaults.triage.contextBloatBytes), a.clipped, traceId);
    sealed?.save();
  }
  return { traceIds: [...groups.keys()], received: records.length };
}

export function storeTurn(db, turn, redactor) {
  const result = parse(turn.result_json, {});
  const observed = result.observation?.snapshot;
  const source = Array.isArray(observed?.spans) ? observed.spans : [];
  const task = db.prepare('SELECT * FROM tasks WHERE owner_id=? AND id=?').get(turn.owner_id,turn.task_id);
  const knownRoot = source.find(s => s.spanId === turn.span_id);
  const fixture = result.evidenceMode === 'protocol-fixture' || /fixture/.test(result.usage?.source ?? '') ||
    knownRoot?.attributes?.['langfuse.environment'] === 'native-protocol-fixture';
  const provenance = result.mode === 'replay' ? 'replay-fixture' : fixture ? 'protocol-fixture' :
    result.mode === 'external' ? 'external-agent' :
      result.mode === 'native' && (result.evidenceMode === 'live-model' || result.usage?.source === 'live-model') ? 'live-model' : 'unverified';
  const root = {
    ...knownRoot, traceId: turn.trace_id, spanId: turn.span_id, name: result.stepId || knownRoot?.name || 'workflow-step',
    kind: 'agent', sessionId: turn.session_id, parentTraceId: turn.previous_trace_id,
    agentId: result.agentId, environment: result.mode === 'replay' ? 'replay' : fixture ? 'native-protocol-fixture' : knownRoot?.environment,
    agentVersion: result.variant ?? task?.agent_variant ?? '', agentHash: result.agentHash ?? task?.agent_hash, model: result.selectedModel,
    status: result.error ? 'ERROR' : turn.status, errorCode: result.error?.code,
    statusMessage: result.error?.message, usage: result.usage, startMs: turn.created_ms, endMs: turn.created_ms + turn.elapsed_ms,
    input: result.input ?? { text: task?.prompt ?? '' }, output: result.reply || result.rejectedOutput || '',
    links: turn.previous_trace_id ? [{traceId:turn.previous_trace_id,spanId:turn.previous_span_id}] : [],
    metadata: { taskId: turn.task_id, stepIndex: turn.step_index, artifacts: result.artifacts, checks: result.checks },
    truncated: observed?.truncated,
  };
  const spans = [root, ...source.filter(s => s !== knownRoot && s?.spanId && s.traceId === turn.trace_id)];
  // Many providers report tool names without tool timestamps. Do not invent timing.
  const tools = result.tools?.length ? result.tools : result.observedTools;
  if (Array.isArray(tools) && !spans.some(s => s.kind === 'tool' || s.attributes?.['langfuse.observation.type'] === 'tool')) {
    tools.slice(0,128).forEach((tool,i) => spans.push({
      traceId: turn.trace_id, spanId: hash(turn.span_id + ':tool:' + i).slice(0,16), parentSpanId: turn.span_id,
      kind: 'tool', name: typeof tool === 'string' ? tool : tool?.name, input: tool?.args ?? tool?.input, output: tool?.result,
      status: tool?.error ? 'ERROR' : 'UNSET', attributes: { 'timing.unavailable': true },
    }));
  }
  return storeSpans(db, spans.map(s => normalize(s, redactor)), {
    source: 'runtime', provenance, ownerId: turn.owner_id, now: turn.created_ms,
  });
}

function visibility(user, where, args) {
  if (user.role === 'user') { where.push('t.owner_id=?'); args.push(user.id); }
  else if (user.role === 'key') where.push("t.source IN ('otlp','http','experiment')");
  else if (user.role !== 'admin') reject(403,'REVIEW_ONLY');
}

export function traceList(db, user, params) {
  const where = [], args = [];
  visibility(user, where, args);
  const search = params.get('q')?.trim();
  if (search) {
    requireValue(search.length <= 256, 'INVALID_SEARCH');
    if (/[\u3040-\u9fff]/u.test(search)) {
      // unicode61 treats Han text as a single word. Keep substring queries usable.
      where.push("instr(t.input_preview || ' ' || t.output_preview || ' ' || t.tool_names || ' ' || t.name,?)>0");
      args.push(search);
    } else {
      where.push('t.rowid IN (SELECT rowid FROM traces_fts WHERE traces_fts MATCH ?)');
      args.push('"' + search.replaceAll('"','""') + '"*');
    }
  }
  for (const [key,column] of Object.entries({source:'source',status:'status',model:'model',version:'agent_version',
    agentVersion:'agent_version',environment:'environment',sessionId:'session_id',experimentId:'experiment_id',provenance:'provenance'})) {
    if (params.get(key)) { where.push('t.' + column + '=?'); args.push(params.get(key)); }
  }
  for (const [key,column] of Object.entries({businessTaskId:'business_task_id',caseId:'case_id',series:'series',cohort:'cohort',trigger:'trigger'})) {
    if (!params.get(key)) continue;
    if (key==='businessTaskId') {
      where.push("((t.source='runtime' AND json_extract(t.metadata_json,'$.taskId')=?) OR EXISTS(SELECT 1 FROM trace_requests r WHERE r.trace_id=t.trace_id AND r.business_task_id=?))");
      args.push(params.get(key));
    } else where.push('EXISTS(SELECT 1 FROM trace_requests r WHERE r.trace_id=t.trace_id AND r.'+column+'=?)');
    args.push(params.get(key));
  }
  if (['1','true'].includes(params.get('bloat'))) where.push('t.has_bloat=1');
  for (const [field,op] of [['minMs','>='],['maxMs','<='],['minScore','>='],['maxScore','<=']]) {
    if (!params.get(field)) continue;
    const value = Number(params.get(field));
    requireValue(Number.isFinite(value), 'INVALID_FILTER');
    where.push(field.endsWith('Ms') ? 't.elapsed_ms' + op + '?' : '(SELECT min(value) FROM scores WHERE trace_id=t.trace_id)' + op + '?');
    args.push(value);
  }
  const from = ' FROM traces t' + (where.length ? ' WHERE ' + where.join(' AND ') : '');
  const { limit,offset } = paging(params);
  const rows = db.prepare(`SELECT t.trace_id,t.name,t.session_id,t.source,t.provenance,t.environment,t.agent_id,t.agent_version,t.model,
    t.status,t.error_code,t.input_preview,t.output_preview,
    (SELECT trigger FROM trace_requests r WHERE r.trace_id=t.trace_id) AS request_trigger,
    CASE WHEN EXISTS(SELECT 1 FROM spans WHERE trace_id=t.trace_id AND ${usableTime}) THEN t.start_ms END AS start_ms,
    t.elapsed_ms,t.ttft_ms,t.input_tokens,t.output_tokens,t.span_count,
    t.has_bloat,t.truncated,t.pinned,t.created_ms,(SELECT min(value) FROM scores WHERE trace_id=t.trace_id) AS min_score,
    (SELECT min(json_extract(g.value,'$.layer')) FROM json_each(t.metadata_json,'$.gates') g
      WHERE CASE WHEN g.type='object' THEN json_extract(g.value,'$.layer') IN ('L1','L2','L3')
        AND json_extract(g.value,'$.status') IN ('failed','fail','blocked') END) AS failed_layer
    ${from} ORDER BY created_ms DESC,t.rowid DESC LIMIT ? OFFSET ?`).all(...args,limit,offset);
  const facets = {};
  const scope = [], values = [];
  visibility(user,scope,values);
  for (const key of ['source','status','model','agent_version','environment']) {
    facets[key === 'agent_version' ? 'version' : key] = db.prepare(`SELECT ${key} AS value,count(*) AS count FROM traces t
      WHERE ${[...scope,key+' IS NOT NULL'].join(' AND ')} GROUP BY ${key} ORDER BY count DESC,value LIMIT 100`).all(...values);
  }
  return { items: rows.map(decode), total: db.prepare('SELECT count(*) AS n' + from).get(...args).n, limit, offset, facets };
}

export function traceDetail(db, user, id) {
  const where = ['t.trace_id=?'], args = [id];
  visibility(user,where,args);
  const trace = db.prepare('SELECT * FROM traces t WHERE ' + where.join(' AND ')).get(...args);
  if (!trace) reject(404,'TRACE_NOT_FOUND');
  const spans = db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY start_ms NULLS LAST, rowid').all(id).map(decode);
  if (!spans.some(s=>s.startMs!=null && !s.attributes['timing.unavailable'])) trace.start_ms=null;
  const scores = db.prepare('SELECT * FROM scores WHERE trace_id=? ORDER BY created_ms,rowid').all(id).map(decode);
  const datasets = user.role !== 'admin' ? [] : db.prepare(`SELECT DISTINCT d.id,d.name,d.slug FROM dataset_items i
    JOIN datasets d ON i.dataset_id=d.id WHERE i.source_trace_id=?`).all(id);
  return { ...decode(trace), spans, scores, datasets };
}

export function pruneTraces(db, { days = 30, max = 50000, now = Date.now(), batch = 500 } = {}) {
  return transaction(db, () => {
    const n = db.prepare('SELECT count(*) AS n FROM traces').get().n;
    const excess = Math.min(batch, Math.max(0, n-max));
    const evict = db.prepare('DELETE FROM traces WHERE rowid IN (SELECT rowid FROM traces WHERE pinned=0 ORDER BY created_ms LIMIT ?)').run(excess);
    const age = db.prepare('DELETE FROM traces WHERE rowid IN (SELECT rowid FROM traces WHERE pinned=0 AND created_ms<? ORDER BY created_ms LIMIT ?)')
      .run(now - days * 86400000, batch - evict.changes);
    return evict.changes + age.changes;
  });
}
