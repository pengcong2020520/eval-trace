import { createHash, randomUUID } from 'node:crypto';
import { createServices } from '../data/services.mjs';
import { createRedactor } from '../observability/redaction.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const problem = (code, status = 409) => { throw Object.assign(new Error(code), { code, status }); };
function compactSnapshot(input){let value=structuredClone(input);if(!value || !Array.isArray(value.spans))return value;for(const cap of [2048,1024,512,128,32]){if(Buffer.byteLength(JSON.stringify(value))<=12000)return value;value.truncated=true;value.spans=value.spans.slice(0,13).map(span=>({...span,attributes:Object.fromEntries(Object.entries(span.attributes || {}).map(([key,item])=>[key,typeof item==='string' && Buffer.byteLength(item)>cap?Buffer.from(item).subarray(0,cap).toString('utf8').replace(/\uFFFD$/,'')+' [TRUNCATED SNAPSHOT]':item]))}));}return {spans:value.spans.slice(0,1).map(span=>({...span,attributes:{'payload.truncated':true}})),truncated:true};}
const parsed = (value, fallback = {}) => value ? JSON.parse(value) : fallback;

/** The application journal is durable before external delivery. Dispatch drains it first. */
export function createControlPlane({ dataDir, db, provider, services = null, tokenLimit = 1000000 }) {
  if (!Number.isSafeInteger(tokenLimit) || tokenLimit < 1) throw new TypeError('tokenLimit must be a positive integer');
  services ||= createServices({ dataDir });
  const q = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const redactor = provider.observability?.redactor || createRedactor();
  db.exec(`CREATE TABLE IF NOT EXISTS platform_journal(id INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,method TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued',code TEXT);
    CREATE TABLE IF NOT EXISTS platform_audit(id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,action TEXT NOT NULL,payload TEXT NOT NULL,created_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS artifact_adoptions(owner_id TEXT NOT NULL,task_id TEXT NOT NULL,path TEXT NOT NULL,sha256 TEXT NOT NULL,distance REAL,method TEXT NOT NULL,created_ms INTEGER NOT NULL,PRIMARY KEY(owner_id,task_id,path));`);
  for (const [name, type] of [['agent_hash','TEXT'],['proposal_json','TEXT'],['scene','TEXT']]) if (!all('PRAGMA table_info(tasks)').some(column => column.name === name)) db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${type}`);
  let draining = null, ready = false, stopped = false, maintenance = null;
  const mode = provider.mode || 'replay';
  const agentId = provider.catalogue?.agentId || provider.agentId || 'doc-architect';
  const fallbackHash = hash(JSON.stringify({ id: agentId, version: '1.0.0', mode, requiredSkills: provider.requiredSkills || [] }));
  function versions() {
    const catalogue = provider.catalogue || provider.catalog;
    return catalogue?.versions || (provider.availableVariants || []).map((id, index) => ({ id, version: id, hash: index === 0 ? fallbackHash : hash(JSON.stringify({ id, mode })) }));
  }
  function redactedFact(payload,owner,method) {const clean=redactor.object(payload);if(clean.snapshot)clean.snapshot=compactSnapshot(clean.snapshot);if(payload.taskId && ['recordTask','recordTurn','recordUsage','recordEvent','enqueueBadcase'].includes(method))clean.taskId=hash(JSON.stringify([owner,payload.taskId]));for(const key of ['sha256','agentHash','traceId'])if(/^[a-f0-9]{32,64}$/.test(payload[key] || ''))clean[key]=payload[key];return clean;}
  function queue(owner, method, payload) { run('INSERT INTO platform_journal(owner,method,payload) VALUES(?,?,?)', owner, method, JSON.stringify(redactedFact(payload,owner,method))); }
  async function drain() {
    if (draining) return draining;
    draining = (async () => {
      for(let batch=0;batch<16;batch++){
        const items=all("SELECT * FROM platform_journal WHERE status='queued' ORDER BY id LIMIT 1000");if(!items.length)return {ready:true};
        for(const item of items){
          try {const payload=parsed(item.payload);if(payload.snapshot)payload.snapshot=compactSnapshot(payload.snapshot);await services[item.method](item.owner,payload);run("UPDATE platform_journal SET status='completed',code=NULL WHERE id=?",item.id);}
          catch(error){run('UPDATE platform_journal SET code=? WHERE id=?',/^[A-Z0-9_]{1,80}$/.test(error.code || '')?error.code:'FACT_DELIVERY_FAILED',item.id);return {ready:false,code:'FACT_DELIVERY_PENDING'};}
        }
      }
      return {ready:false,code:'FACT_DELIVERY_CAPACITY_PENDING'};
    })().finally(() => { draining = null; });
    return draining;
  }
  function audit(actorId, action, payload = {}) { run('INSERT INTO platform_audit VALUES(?,?,?,?,?)', randomUUID(), actorId, action, JSON.stringify(redactedFact(payload,actorId,null)), Date.now()); }
  function sessionFact(session) { queue(session.owner_id, 'recordSession', { id: session.id, name: session.name }); }
  function taskFact(task) {
    const result = parsed(task.result_json);const receipts=all('SELECT result_json FROM turns WHERE owner_id=? AND task_id=?',task.owner_id,task.id).map(row=>parsed(row.result_json).usage);const accountingComplete=receipts.length>0 && receipts.every(usage=>usage && usage.priced!==false && Number.isFinite(usage.estimatedCost) && ['CNY','USD'].includes(usage.currency));
    queue(task.owner_id, 'recordTask', { taskId: task.id, threadId: task.session_id, variant: task.agent_variant || `${agentId}@1.0.0`, agentHash: task.agent_hash || fallbackHash,
      accountingComplete,status: task.status === 'proposed' ? 'queued' : task.status, isSeed: false, isEval: /^eval_slot_/.test(q('SELECT username FROM users WHERE id=?',task.owner_id)?.username || ''),
      createdAt: new Date(task.created_ms).toISOString(), finishedAt: ['completed','failed','cancelled'].includes(task.status) ? new Date(task.updated_ms).toISOString() : null,
      elapsedMs: all('SELECT elapsed_ms FROM turns WHERE owner_id=? AND task_id=?', task.owner_id, task.id).reduce((sum,row)=>sum+row.elapsed_ms,0), reviseCount: task.revise_count, contractPassed: task.status === 'completed' ? result.checks?.every(check=>check.passed === true) === true : null });
  }
  function snapshot(turn) {
    const result = parsed(turn.result_json), observed = result.observation?.snapshot;
    return compactSnapshot(redactor.object(observed || { spans: [{ traceId: turn.trace_id, spanId: turn.span_id, name: 'workflow-step-execute', startMs: turn.created_ms, endMs: turn.created_ms+turn.elapsed_ms, status: result.error ? 'ERROR':'OK',
      links: turn.previous_trace_id ? [{traceId:turn.previous_trace_id,spanId:turn.previous_span_id}] : [], attributes: { 'latency.step_exec_ms':turn.elapsed_ms,'payload.source':mode === 'replay' ? 'protocol-fixture':'live-model','langfuse.observation.input': '[local task input omitted]', 'langfuse.observation.output': String(result.reply || '').slice(0,2000) } }], truncated: String(result.reply || '').length>2000 }));
  }
  function turnFact(turn) {
    queue(turn.owner_id,'recordTurn',{id:turn.id,taskId:turn.task_id,traceId:turn.trace_id,stepIndex:turn.step_index,elapsedMs:turn.elapsed_ms,snapshot:snapshot(turn)});
    const usage = parsed(turn.result_json).usage;
    if (usage && Number.isFinite(usage.estimatedCost) && ['CNY','USD'].includes(usage.currency)) queue(turn.owner_id,'recordUsage',{id:turn.id,taskId:turn.task_id,cost:usage.estimatedCost,currency:usage.currency,priceKnown:true,source:mode==='replay'?'fixture':'live'});
  }
  function event(owner, taskId, type, key = type, extra = {}) { queue(owner,'recordEvent',{taskId,type,key,...extra}); }
  function budget(owner) {
    const start = new Date(); start.setUTCHours(0,0,0,0);
    const turns=all('SELECT result_json FROM turns WHERE owner_id=? AND created_ms>=?',owner,start.getTime()).map(row=>parsed(row.result_json));const missingUsage=mode==='native'?turns.filter(row=>row.error && !row.usage).length:0;const items=turns.map(row=>row.usage).filter(Boolean);
    const inputTokens = items.reduce((sum,item)=>sum+(item.inputTokens || 0),0), outputTokens = items.reduce((sum,item)=>sum+(item.outputTokens || 0),0), total=inputTokens+outputTokens;
    const currencies = [...new Set(items.map(item=>item.currency).filter(Boolean))];
    const known = missingUsage===0 && items.every(item=>Number.isFinite(item.estimatedCost) && item.currency);
    const cashCost = items.length ? known && currencies.length===1 ? items.reduce((sum,item)=>sum+item.estimatedCost,0):null : mode==='replay'?0:null;
    const go=items.filter(item=>item.pricingSource==='provider-reported-go');
    const list = go.map(item=>item.listCostUsd), allowances=go.map(item=>item.reportedAllowance);
    return {period:'today-UTC',unaccountedTurns:missingUsage+items.filter(item=>item.priced===false).length,inputTokens,outputTokens,limitTokens:tokenLimit,percent:Math.min(100,Math.round(total/tokenLimit*1000)/10),exceeded:total>=tokenLimit,downgraded:total>=tokenLimit*0.8 && !!provider.fastModel,cashCost,currency:currencies.length===1?currencies[0]:mode==='replay'?'CNY':null,
      cashCostSource:mode==='replay'?'protocol-fixture':'observed-gateway-usage',listCost:missingUsage===0 && list.length && list.every(Number.isFinite)?list.reduce((a,b)=>a+b,0):null,reportedAllowance:missingUsage===0 && allowances.length && allowances.every(Number.isFinite)?allowances.reduce((a,b)=>a+b,0):null,subscriptionAllocation:null};
  }
  async function binding(_owner, forcedVariant = null) {
    const list = versions();
    const selected = forcedVariant ? list.find(item => (item.variant || item.version || item.id) === forcedVariant) : list[0];
    if (forcedVariant && !selected) problem('INVALID_VARIANT', 400);
    return { variant: selected?.variant || selected?.version || selected?.id || null, agentHash: selected?.hash || fallbackHash };
  }
  async function beforeDispatch(task) {
    const delivered=await drain(); if (!delivered.ready) problem('FACT_DELIVERY_PENDING',503);
    const current=budget(task.owner_id); if(current.exceeded) problem('BUDGET_EXHAUSTED',429);
    return current.downgraded?'fast':'quality';
  }
  const timer=setInterval(()=>{if(!stopped && !maintenance){maintenance=drain().then(async()=>{if(services.worker)await Promise.all(all('SELECT id FROM users').map(row=>services.worker.pollOwner(row.id)));}).catch(()=>{}).finally(()=>{maintenance=null;});}},1000);timer.unref();
  return {services,agentId,redactor,queue,drain,audit,sessionFact,taskFact,turnFact,event,snapshot,budget,binding,beforeDispatch,versions,
    async ready(){if(ready)return;await services.ready();for(const session of all('SELECT * FROM sessions')) sessionFact(session);for(const task of all('SELECT * FROM tasks'))taskFact(task);for(const turn of all('SELECT * FROM turns'))turnFact(turn);
      const synced=await drain();if(!synced.ready)problem('FACT_DELIVERY_PENDING',503);ready=true;},
    workbench(owner,viewer,activeOwners){const info=provider.runtimeInfo?.() || [];const latest=all('SELECT result_json FROM turns WHERE owner_id=? ORDER BY created_ms DESC LIMIT 1',owner).map(row=>parsed(row.result_json))[0];return {viewer,mode,storageMode:services.mode,agent:{id:agentId,version:latest?.variant || versions()[0]?.version || '1.0.0',hash:latest?.agentHash || versions()[0]?.hash || fallbackHash},selectedModel:latest?.selectedModel || provider.model || null,modelSource:latest?.modelSource || (mode==='replay'?'protocol-fixture':'configured-quality'),runtime:{activeOwners,limit:4,uid:info.find(row=>row.ownerId===owner)?.uid ?? null,isolationVerified:provider.sandbox==='linux-uid-read-only-native',isolation:provider.sandbox || 'directory-and-auth-demo'},budget:budget(owner),capabilities:{proposals:true,previews:true,adoption:true}};},
    traces(session){return all('SELECT * FROM turns WHERE session_id=? AND owner_id=? ORDER BY created_ms,rowid',session.id,session.owner_id).map(turn=>({turnId:turn.id,taskId:turn.task_id,stepIndex:turn.step_index,traceId:turn.trace_id,spanId:turn.span_id,links:turn.previous_trace_id?[{traceId:turn.previous_trace_id,spanId:turn.previous_span_id}]:[],elapsedMs:turn.elapsed_ms,queueWaitMs:parsed(turn.result_json).observation?.snapshot?.spans?.[0]?.attributes?.['latency.queue_wait_ms'] ?? null,source:mode==='replay'?'protocol-fixture':'observed-native-execution',snapshot:snapshot(turn),truncated:snapshot(turn).truncated,reasoningMode:snapshot(turn).spans?.some(span=>span.attributes?.['gen_ai.reasoning.mode']==='summary')?'summary':'unavailable'}));},
    async flywheel(){const boxes=(await Promise.all(all('SELECT id FROM users').map(row=>services.store.outbox(row.id)))).flat();return {source:services.mode,signals:q('SELECT COUNT(*) AS n FROM feedback').n,queuedForReview:q('SELECT COUNT(*) AS n FROM triage').n,annotated:q("SELECT COUNT(*) AS n FROM triage WHERE status='annotated'").n,savedRegressionCases:q('SELECT COUNT(*) AS n FROM cases').n,committedRepositoryAssertions:null,factDeliveryPending:q("SELECT COUNT(*) AS n FROM platform_journal WHERE status='queued'").n,outbox:{queued:boxes.filter(row=>row.status==='queued').length,running:boxes.filter(row=>row.status==='running').length,completed:boxes.filter(row=>row.status==='completed').length,dead:boxes.filter(row=>row.status==='dead').length,hydrated:boxes.filter(row=>row.hydrated).length},observability:provider.observability?.counters || null};},
    async close(){
      stopped=true;clearInterval(timer);
      try {
        // Settle every started operation even when another drain already failed.
        const pending=await Promise.allSettled([maintenance,draining]);
        const failed=pending.find(result=>result.status==='rejected');
        if(failed)throw failed.reason;
        await drain();
      } finally {await services.close();}
    }
  };
}
