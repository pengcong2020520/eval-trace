import {hash, isObject, json, reject, requireValue} from './contracts.mjs';
import {delivered, readEvaluations, recordEvaluation} from './evaluation-receipts.mjs';
import {evidencePath} from './retrieval-evidence.mjs';
import {evidenceIds} from '../observability/lineage.mjs';
import {localJudgeProfile, scoreLocally} from '../eval/local-judge.mjs';
import {transaction} from './sql.mjs';

// Only show the judge excerpts actually supplied on the delivered path.
// Never use a draft, a future turn, producer scores or the previous verdict.
function references(trace) {
  const {writer,context,delivered:linked}=evidencePath(trace.spans);
  if(!linked||!writer||!context||context.truncated||writer.truncated)return [];
  const provided=evidenceIds(context.output?.evidence),passages=context.output?.passages;
  const consumed=writer.input?.evidence==null?provided:evidenceIds(writer.input.evidence);
  const items=writer.output?.supporting??[{id:writer.output?.citations?.[0],quote:writer.output?.quote}];
  if(!Array.isArray(items)||!Array.isArray(passages)||!provided||!consumed)return [];
  const result=[];
  for(const item of items) {
    const {id,quote}=item??{};
    if(!provided.includes(id)||!consumed.includes(id)||typeof quote!=='string'||!quote.trim()||quote.includes('[REDACTED'))continue;
    const excerpts=passages.filter(p=>p?.id===id);
    if(excerpts.length===1&&typeof excerpts[0].text==='string'&&excerpts[0].text.includes(quote))
      result.push({id,quote});
  }
  return result;
}

export function requestJudging({db,config,redactor,platform,conversation}) {
  const profile=config==null?null:localJudgeProfile(config);
  const jobs=new Map(),stop=new AbortController();
  if(profile&&json(profile)!==json(redactor.object(profile)))reject(400,'INVALID_LOCAL_JUDGE_PROFILE');
  function prepare(trace,body) {
    const request=trace.metadata.requestTrace;
    if(!request)reject(409,'SEALED_REQUEST_REQUIRED');
    const {judge,evidenceHash}=readEvaluations(db,trace);
    if(evidenceHash!==body.evidenceHash)reject(409,'EVALUATION_BINDING_MISMATCH');
    if(request.evaluation?.judgeDigest!=null&&request.evaluation.judgeDigest!==profile.digest)
      reject(409,'JUDGE_PROFILE_MISMATCH');
    if(judge&&judge.capture?.digest!==profile.digest)reject(409,'EVALUATION_RECEIPT_CONFLICT');
    const delivery=delivered(trace);
    if(!delivery.matches)reject(409,'UNVERIFIED_DELIVERY');
    const history=conversation(db,trace),initial=request.evaluation?.initialHistory??[];
    if(history.incomplete||!Array.isArray(initial)||!initial.every(m=>isObject(m)&&
        ['user','assistant'].includes(m.role)&&typeof m.content==='string'&&m.content.trim()&&!m.content.includes('[REDACTED')))
      reject(409,'INCOMPLETE_JUDGE_CONTEXT');
    const messages=[...initial.map(({role,content})=>({role,content})),...history.messages];
    if(messages.at(-1)?.role!=='user')reject(409,'INCOMPLETE_JUDGE_CONTEXT');
    const packet={messages,text:delivery.text,references:references(trace)};
    return {judge,packet,evidenceHash,binding:hash(json([evidenceHash,packet]))};
  }
  async function run({user,traceId,read,current}) {
    if(user.role!=='admin')reject(403,'ADMIN_REQUIRED');
    if(!profile)reject(409,'LOCAL_JUDGE_DISABLED');
    const body=await read();
    requireValue(isObject(body)&&Object.keys(body).length===1&&typeof body.evidenceHash==='string','INVALID_JUDGE_REQUEST');
    const trace=current(),snap=prepare(trace,body);
    const reply=duplicate=>({traceId,duplicate,receipt:readEvaluations(db,trace).judge});
    if(snap.judge)return reply(true);
    if(jobs.has(traceId)){
      await jobs.get(traceId);
      if(!prepare(current(),body).judge)reject(409,'EVALUATION_BINDING_MISMATCH');
      return reply(true);
    }
    if(jobs.size>=4)reject(429,'LOCAL_JUDGE_BUSY');
    const task=scoreLocally(profile,snap.packet,stop.signal).then(grade=>transaction(db,()=>{
      if(stop.signal.aborted)reject(503,'LOCAL_JUDGE_CANCELLED');
      if(prepare(current(),body).binding!==snap.binding)reject(409,'EVALUATION_BINDING_MISMATCH');
      const safe=redactor.object(grade);
      if(json(grade)!==json(safe))reject(502,'INVALID_JUDGE_BALLOT');
      recordEvaluation(db,trace,{...safe,scope:'request',sessionId:trace.sessionId,
        evaluator:'local-model',requests:[{traceId,evidenceHash:snap.evidenceHash}]},safe.capture);
      platform.audit(user.id,'request_judged',{traceId,receiptId:safe.receiptId,profile:profile.digest});
    })).finally(()=>jobs.delete(traceId));
    jobs.set(traceId,task);
    await task;
    return reply(false);
  }
  return {run,available:!!profile,digest:profile?.digest,close(){stop.abort();return Promise.allSettled([...jobs.values()])}};
}
