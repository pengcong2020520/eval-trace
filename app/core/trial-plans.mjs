import {randomInt,randomUUID} from 'node:crypto';
import {decode,hash,isObject,json,reject,requireValue} from './contracts.mjs';
import {evidencePath,message} from './retrieval-evidence.mjs';
import {validRepeat} from '../eval/stability.mjs';
import defaults from '../eval/defaults.json' with {type:'json'};

// Plans contain fingerprints of the exogenous inputs, not copies of the dialogue.
// Observations are written in the transaction that seals the actual request.
export function installTrialPlans(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS trial_plans(
    id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,series TEXT NOT NULL,cohort TEXT NOT NULL,
    digest TEXT NOT NULL,profile_json TEXT NOT NULL,created_ms INTEGER NOT NULL,
    UNIQUE(owner_id,series,cohort));
    CREATE TABLE IF NOT EXISTS trial_slots(
    session_id TEXT PRIMARY KEY,plan_id TEXT NOT NULL REFERENCES trial_plans(id) ON DELETE CASCADE,
    case_id TEXT NOT NULL,trial INTEGER NOT NULL,seed INTEGER NOT NULL,
    topic TEXT NOT NULL,initial_hash TEXT NOT NULL,inputs_json TEXT NOT NULL,
    UNIQUE(plan_id,case_id,trial),UNIQUE(plan_id,seed));
    CREATE TABLE IF NOT EXISTS trial_executions(
    trace_id TEXT PRIMARY KEY REFERENCES trace_requests(trace_id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,session_id TEXT NOT NULL REFERENCES trial_slots(session_id),
    position INTEGER NOT NULL,receipt TEXT,defect TEXT,UNIQUE(session_id,position));
    CREATE INDEX IF NOT EXISTS idx_execution_receipts ON trial_executions(owner_id,receipt)`);
}

const identifier=v=>typeof v==='string'&&/^[\w:.@-]{1,160}$/.test(v);
const label=(v,max=96)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&!v.includes('[REDACTED');
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const only=(o,keys)=>isObject(o)&&Object.keys(o).every(k=>keys.includes(k));

function manifest(body,judgeDigest) {
  const {series,cohort,agent,model,revision,conditionDigest,scenarios,repeat}=body??{};
  requireValue(only(body,['series','cohort','agent','model','revision','conditionDigest','scenarios','repeat'])&&
    identifier(series)&&identifier(cohort)&&validRepeat(repeat)&&repeat>=2&&
    only(agent,['id','version','hash','environment'])&&identifier(agent.id)&&label(agent.version)&&
    label(agent.hash,160)&&(agent.environment==null||label(agent.environment))&&
    label(model,160)&&label(revision,160)&&digest(conditionDigest)&&Array.isArray(scenarios)&&scenarios.length&&
    scenarios.every(s=>only(s,['caseId','topic','inputs','initialHash'])&&identifier(s.caseId)&&label(s.topic)&&
      digest(s.initialHash)&&Array.isArray(s.inputs)&&s.inputs.length>0&&s.inputs.length<=100&&s.inputs.every(digest))&&
    new Set(scenarios.map(s=>s.caseId)).size===scenarios.length,'INVALID_TRIAL_PLAN');
  if(scenarios.reduce((n,s)=>n+s.inputs.length*repeat,0)>defaults.traces.investigationLimit)
    reject(413,'TRIAL_PLAN_TOO_LARGE');
  const profile={agent:[agent.id,agent.version,agent.hash,agent.environment??null],model,revision,conditionDigest,repeat,judgeDigest};
  const cases=scenarios.map(s=>[s.caseId,s.topic,s.inputs,s.initialHash]);
  return {series,cohort,profile,scenarios,fingerprint:hash(json([profile,cases]))};
}

// An authenticated operator may resume an identical plan. Changing the model,
// rubric, prompt sequence or any fixed condition requires another cohort.
export function registerTrials(db,owner,body,judgeDigest) {
  if(!judgeDigest)reject(409,'LOCAL_JUDGE_DISABLED');
  const {series,cohort,profile,scenarios,fingerprint}=manifest(body,judgeDigest);
  const previous=decode(db.prepare('SELECT * FROM trial_plans WHERE owner_id=? AND series=? AND cohort=?')
    .get(owner,series,cohort));
  if(previous&&previous.digest!==fingerprint)reject(409,'TRIAL_PLAN_CONFLICT');
  const id=previous?.id??randomUUID(),createdMs=previous?.createdMs??Date.now();
  if(!previous){
    if(db.prepare("SELECT 1 FROM trace_requests WHERE owner_id=? AND source='http' AND series=? AND cohort=? LIMIT 1")
      .get(owner,series,cohort))reject(409,'TRIAL_PLAN_CONFLICT');
    db.prepare('INSERT INTO trial_plans VALUES(?,?,?,?,?,?,?)').run(id,owner,series,cohort,fingerprint,json(profile),createdMs);
    const add=db.prepare('INSERT INTO trial_slots VALUES(?,?,?,?,?,?,?,?)'),seeds=new Set();
    for(const item of scenarios)for(let trial=1;trial<=profile.repeat;trial++){
      let seed;
      do {seed=randomInt(1,0x80000000)} while(seeds.has(seed));
      seeds.add(seed);
      add.run(randomUUID(),id,item.caseId,trial,seed,item.topic,item.initialHash,json(item.inputs));
    }
  }
  const rows=db.prepare(`SELECT s.session_id,s.case_id,s.trial,s.seed,e.trace_id,e.position
    FROM trial_slots s LEFT JOIN trial_executions e USING(session_id) WHERE s.plan_id=? ORDER BY s.rowid,e.position`).all(id);
  const slots=[];
  for(const r of rows.map(decode)){
    if(slots.at(-1)?.sessionId!==r.sessionId)
      slots.push({caseId:r.caseId,trial:r.trial,sessionId:r.sessionId,seed:r.seed,requests:[]});
    if(r.traceId)slots.at(-1).requests.push({traceId:r.traceId,position:r.position});
  }
  return {id,createdMs,judgeDigest,digest:fingerprint,slots};
}

function execution(steps,root,profile,seed) {
  const {delivered,delivery,writer,assembly}=evidencePath(steps);
  if(!delivered||message(delivery.output)!==message(root.output))return {defect:'unverified_delivery'};
  if(!writer||delivery.input?.assemblyId!==assembly.spanId||!identifier(writer.attributes.receipt))
    return {defect:'missing_receipt'};
  const {receipt,modelRevision}=writer.attributes;
  const matched=writer.model===profile.model&&modelRevision===profile.revision&&writer.attributes.seed===seed;
  return {receipt,defect:matched?null:'mixed_conditions'};
}

export function bindTrial(db,owner,source,root,steps) {
  const request=root.metadata.requestTrace,ev=request.evaluation;
  const slot=decode(db.prepare(`SELECT s.*,p.owner_id,p.series,p.cohort,p.profile_json
    FROM trial_slots s JOIN trial_plans p ON p.id=s.plan_id WHERE s.session_id=?`).get(root.sessionId));
  if(!slot){
    if(ev?.planId!=null||ev&&source==='http'&&db.prepare(
      'SELECT 1 FROM trial_plans WHERE owner_id=? AND series=? AND cohort=?').get(owner,ev.series,ev.cohort))
      reject(409,'TRIAL_BINDING_MISMATCH');
    return;
  }
  const p=slot.profile;
  if(source!=='http'||owner!==slot.ownerId||!ev||ev.planId!==slot.planId||
    ev.series!==slot.series||ev.cohort!==slot.cohort||ev.trial!==slot.trial||ev.seed!==slot.seed||
    ev.caseId!==slot.caseId||ev.topic!==slot.topic||ev.repeat!==p.repeat||ev.origin!=='observed'||ev.eligible===false||
    ev.channel!=null||ev.judgeDigest!==p.judgeDigest||ev.conditionDigest!==p.conditionDigest||
    request.trigger!=='user'||request.total!==slot.inputs.length||!Array.isArray(ev.initialHistory)||
    hash(json(ev.initialHistory))!==slot.initialHash||typeof root.input!=='string'||
    hash(root.input)!==slot.inputs[request.position-1]||root.truncated||
    json([root.agentId,root.agentVersion,root.agentHash,root.environment??null])!==json(p.agent))
    reject(409,'TRIAL_BINDING_MISMATCH');
  const {receipt,defect}=execution(steps,root,p,slot.seed);
  return ()=>db.prepare('INSERT INTO trial_executions VALUES(?,?,?,?,?,?)')
    .run(root.traceId,owner,root.sessionId,request.position,receipt??null,defect);
}
