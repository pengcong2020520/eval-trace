import { randomUUID } from 'node:crypto';
import { digest } from '../eval/validation.mjs';
import { runMetrics } from '../eval/paired-statistics.mjs';
import { decode, hash, integer, isObject, json, parse, reject, requireValue, textField } from './contracts.mjs';
import { normalize } from './telemetry.mjs';
import { storeSpans } from './trace-store.mjs';
import { trialEvidence, trialPlan } from './trial-evidence.mjs';

const amount = value => Number.isFinite(value) && value>=0 ? value : null;
const known = value => typeof value === 'string' && value.trim() ? value.slice(0,256) : null;

function provenanceOf(input, trusted) {
  const claimed = input.provenance ?? input.source;
  if (input.syntheticEvidence || input.provider === 'replay' || ['fixture','protocol-fixture','replay-fixture','handwritten-protocol-fixture'].includes(claimed)) {
    return 'replay-fixture';
  }
  if (trusted && claimed === 'live-model') return 'live-model';
  return 'external-agent';
}

function prepareTrial(report,row,raw,versionItem,plan,server) {
  requireValue(isObject(raw),'INVALID_TRIAL');
  const outcome = raw.pass ?? raw.passed;
  requireValue(typeof outcome === 'boolean','BINARY_OUTCOME_REQUIRED');
  const output = raw.output ?? raw.reply ?? raw.text ?? null;
  const usage = raw.usage ?? raw.observedUsage ?? {};
  const elapsedMs = amount(raw.elapsedMs);
  const costAmount = usage.priced === false ? null : amount(raw.costAmount ?? usage.estimatedCost);
  const currency = raw.costCurrency ?? usage.currency;
  const costCurrency = ['USD','CNY'].includes(currency) ? currency : null;
  const totalTokens = amount(raw.totalTokens ?? usage.totalTokens) ??
    (amount(usage.inputTokens) !== null && amount(usage.outputTokens) !== null ? usage.inputTokens+usage.outputTokens : null);
  const failed = raw.status === 'failed' || raw.status === 'cancelled';
  const passed = !failed && outcome;
  const result = {
    title:known(row.title),...trialEvidence(report,row,raw,versionItem,plan,server),output,usage,totalTokens,passed,
    reportedStatus:known(raw.status),
    failureCode:known(raw.failureCode),failures:Array.isArray(raw.failures)?raw.failures.slice(0,50):[],
    checks:Array.isArray(raw.checks)?raw.checks.slice(0,100):[],
    roleSteps:Array.isArray(raw.roleSteps)?raw.roleSteps.slice(0,64):[],
    artifacts:Array.isArray(raw.artifacts)?raw.artifacts.slice(0,32):[],
    disagreement:raw.disagreement === true || raw.judgeDisagreement === true,
    stateRetentionPassed:raw.stateRetentionPassed ?? null,
    reportedTraceId:known(raw.traceId),
    traceIds:Array.isArray(raw.traceIds) ? raw.traceIds.map(known).filter(Boolean).slice(0,128) : [],
    tools:Array.isArray(raw.tools)?raw.tools.slice(0,128):[],
  };
  if (!row.trials && row.total > 1) {
    requireValue(Number.isSafeInteger(row.total) && row.total<=1000000 && Number.isSafeInteger(row.successes)
      && row.successes>=0 && row.successes<=row.total,'INVALID_COUNTS');
    result.total=row.total; result.successes=row.successes;
  }
  return {passed:Number(passed), elapsedMs,costAmount,costCurrency,result,
    status:result.total?'aggregate':result.reasons.length?'blocked':failed?'error':'completed'};
}

function trialSpans(trial, run, redactor) {
  const {traceId,result,elapsedMs} = trial;
  const spanId=hash(traceId).slice(0,16);
  const root = {
    traceId,spanId,kind:'agent',name:trial.itemKey,agentId:run.agentId,agentVersion:run.agentVersion,agentHash:run.agentHash,
    status:['error','blocked'].includes(trial.status)?'ERROR':'OK',errorCode:result.failureCode,elapsedMs,input:result.input,output:result.output,
    usage:result.usage,costAmount:trial.costAmount,costCurrency:trial.costCurrency,model:result.usage?.model,
    links:result.traceIds.map(traceId=>({traceId})),
    metadata:{ sourceTraceId:result.reportedTraceId,artifacts:result.artifacts,checks:result.checks,details:trial.status },
  };
  const roles = result.roleSteps.filter(isObject).map((step,i)=>({
    traceId,spanId:hash(traceId+':role:'+i).slice(0,16),parentSpanId:spanId,kind:'agent',
    name:step.role ?? step.stage,status:step.status,elapsedMs:step.elapsedMs,input:step.input,output:step.output,
    attributes:{role:step.role,stage:step.stage,checks:step.checks,'timing.unavailable':true},
  }));
  const tools = result.tools.map((tool,i)=>({
    traceId,spanId:hash(traceId+':tool:'+i).slice(0,16),parentSpanId:spanId,kind:'tool',
    name:typeof tool==='string'?tool:tool?.name,status:tool?.status,elapsedMs:tool?.elapsedMs,
    input:tool?.args ?? tool?.input,output:tool?.result ?? tool?.output,attributes:{'timing.unavailable':true},
  }));
  return [root,...roles,...tools].map(s=>normalize(s,redactor));
}

// Called inside the caller's single transaction for both arms of an import.
export function storeExperiment(db,source,{userId,redactor,trusted=false,id=randomUUID(),existing=false,groupId=null,arm=null}={}) {
  const input = parse(json(redactor.object(parse(json(source)))));
  const rows = input.cases ?? input.results ?? input.items;
  requireValue(Array.isArray(rows) && rows.length>0 && rows.length<=2000,'EXPERIMENT_CASES_REQUIRED');
  const versionId = input.versionId ?? null;
  if (versionId !== null) requireValue(typeof versionId === 'string','INVALID_VERSION');
  const version = versionId && db.prepare('SELECT * FROM dataset_versions WHERE id=? AND frozen=1').get(versionId);
  if (versionId && !version) reject(404,'VERSION_NOT_FOUND');
  const items = new Map((version ? db.prepare('SELECT * FROM dataset_items WHERE version_id=?').all(versionId) : []).map(row=>[row.item_key,decode(row)]));
  const armVersion = known(input.agentVersion ?? input.variant) ?? arm;
  const repeat = integer(input.repeatK ?? input.repeat, Math.max(...rows.map(r=>Array.isArray(r?.trials)?r.trials.length:1)),1,100);
  const k = integer(input.k,repeat,1,repeat);
  const run = {id,createdMs:Date.now(),agentId:known(input.agentId),agentVersion:armVersion,agentHash:known(input.agentHash)};
  const name = known(input.name ?? input.label) ?? armVersion ?? 'Experiment';
  const provenance = provenanceOf(input,trusted);
  const seen = new Set(),trials=[];
  const sampleCount=rows.reduce((n,row)=>n+(Array.isArray(row?.trials)?row.trials.length:1),0);
  for(const row of rows) {
    requireValue(isObject(row),'INVALID_CASE');
    const itemKey=textField(row.itemKey ?? row.id,160);
    requireValue(!seen.has(itemKey),'DUPLICATE_ITEM_KEY');seen.add(itemKey);
    const item = items.get(itemKey);
    if (version && !item) reject(409,'ITEM_VERSION_MISMATCH');
    if (item && row.input != null && digest(row.input)!==digest(item.input)) reject(409,'ITEM_INPUT_MISMATCH');
    const samples = row.trials ?? [row];
    requireValue(Array.isArray(samples) && samples.length>=1 && samples.length<=100 && trials.length+samples.length<=5000,'INVALID_TRIAL_COUNT');
    const plan=trialPlan(input,row,samples,sampleCount);
    const order=['trialIndex','trial'].find(key=>Number.isSafeInteger(samples[0]?.[key]));
    const ordered=order&&!plan.reasons.includes('TRIAL_INDEX_CONFLICT')?samples.toSorted((a,b)=>a[order]-b[order]):samples;
    for(const [index,sample] of ordered.entries()) {
      const trial = prepareTrial(input,row,sample,item,plan,trusted&&existing);
      trials.push({ ...trial,id:randomUUID(),itemKey,itemId:item?.id ?? null,trialIndex:index,
        traceId:hash(json([id,itemKey,index])).slice(0,32) });
    }
  }
  const metrics = runMetrics(trials,k);
  const evidenceSha256=digest(trials.map(({itemKey,result:r})=>
    [itemKey,r.inputType,r.inputHash,r.inputBindingSha256??null,r.revisionHash??null,r.scoringHash]).sort(([a],[b])=>a.localeCompare(b)));
  const datasetSha = version?.content_sha256 ?? known(input.datasetSha256) ?? evidenceSha256;
  const config=json({groupId,arm,kind:known(input.kind),origin:trusted?'local':'import',k,admission:'diagnostic_only',evidenceSha256});
  if (existing) {
    const saved=db.prepare(`UPDATE experiments SET status='completed',summary_json=?,config_json=?,provenance=?,updated_ms=?
      WHERE id=? AND status='running' AND created_by=?`).run(json(metrics),config,provenance,Date.now(),id,userId);
    if (!saved.changes) reject(409,'EXPERIMENT_STATE_CHANGED');
  } else {
    db.prepare(`INSERT INTO experiments(id,name,version_id,dataset_sha256,agent_id,agent_version,agent_hash,provider,provenance,
      repeat_k,status,summary_json,config_json,created_by,created_ms,updated_ms)
      VALUES(?,?,?,?,?,?,?,?,?,?,'completed',?,?,?,?,?)`)
      .run(id,name,versionId,datasetSha,run.agentId,armVersion,run.agentHash,known(input.provider),provenance,repeat,
        json(metrics),config,userId,run.createdMs,run.createdMs);
  }
  const add = db.prepare(`INSERT INTO trials(id,experiment_id,dataset_item_id,item_key,trial_index,trace_id,status,
    passed,elapsed_ms,cost_amount,cost_currency,result_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  const score = db.prepare(`INSERT INTO scores(id,target_type,target_id,trace_id,name,value,source,created_ms) VALUES(?,'trial',?,?,'L1',?,?,?)`);
  for (const t of trials) {
    storeSpans(db,trialSpans(t,run,redactor),{ownerId:userId,source:'experiment',provenance,now:run.createdMs,
      experimentId:id,itemId:t.itemId,trialIndex:t.trialIndex});
    add.run(t.id,id,t.itemId,t.itemKey,t.trialIndex,t.traceId,t.status,t.passed,t.elapsedMs,t.costAmount,t.costCurrency,json(t.result));
    if (!t.result.reasons.length) score.run(randomUUID(),t.id,t.traceId,t.passed,trusted?'observed':'reported',run.createdMs);
  }
  return { id,name,provenance,summary:metrics };
}

export function storeReport(db,input,context) {
  if (input.baseline || input.candidate) {
    requireValue(isObject(input.baseline) && isObject(input.candidate),'PAIR_REQUIRED');
    const groupId = randomUUID();
    const { baseline,candidate,...common } = input;
    const save = (arm,data) => storeExperiment(db,{
      ...common,...data,name:input[arm+'Label'] ?? data.name ?? data.label ?? data.variant ?? arm,
      agentVersion:data.agentVersion ?? data.variant ?? input[arm+'Variant'] ?? arm,
    },{...context,arm,groupId});
    return {groupId,baseline:save('baseline',baseline),candidate:save('candidate',candidate)};
  }
  return storeExperiment(db,input,context);
}

export function experiment(db,id) {
  const run = decode(db.prepare('SELECT * FROM experiments WHERE id=?').get(textField(id,180)));
  if (!run) reject(404,'EXPERIMENT_NOT_FOUND');
  return run;
}

export function loadTrials(db,id,item=null,detail=false) {
  const args=item?[id,item]:[id];
  const fields = detail ? 'result_json' : `json_object('title',json_extract(result_json,'$.title'),'inputHash',json_extract(result_json,'$.inputHash'),
    'inputType',json_extract(result_json,'$.inputType'),'planned',json_extract(result_json,'$.planned'),'reasons',json_extract(result_json,'$.reasons'),
    'revisionHash',json_extract(result_json,'$.revisionHash'),
    'scoringHash',json_extract(result_json,'$.scoringHash'),'inputBindingSha256',json_extract(result_json,'$.inputBindingSha256'),
    'totalTokens',json_extract(result_json,'$.totalTokens'),'disagreement',json_extract(result_json,'$.disagreement'),
    'failureCode',json_extract(result_json,'$.failureCode'),'total',json_extract(result_json,'$.total'),
    'successes',json_extract(result_json,'$.successes')) AS result_json`;
  return db.prepare(`SELECT id,item_key,trial_index,trace_id,status,passed,elapsed_ms,cost_amount,cost_currency,${fields}
    FROM trials WHERE experiment_id=?${item?' AND item_key=?':''} ORDER BY item_key,trial_index`).all(...args).map(row=>{
    const t = decode(row);
    // Older stored rows could overwrite a conflicting observation with the
    // case header. Keep the receipt visible without certifying it again.
    if (!Array.isArray(t.result.reasons)) t.result.reasons=['OUTCOME_UNVERIFIED'];
    if (t.result?.disagreement === 1) t.result.disagreement=true;
    return t;
  });
}
