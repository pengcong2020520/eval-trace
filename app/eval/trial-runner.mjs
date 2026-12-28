import {createHash} from 'node:crypto';

const hash=text=>createHash('sha256').update(text).digest('hex');
const fingerprint=value=>hash(JSON.stringify(value));
const validText=v=>typeof v==='string'&&!!v.trim()&&!v.includes('[REDACTED');
function check(value,code) {
  if(!value)throw Object.assign(new Error(code),{code});
}

// Send only fingerprints to registration. The actual prompts are recorded once
// in the normal trace, never embedded in a platform-specific agent template.
export function trialManifest(definition) {
  const {series,cohort,agent,model,revision,conditions,repeat,scenarios}=definition;
  check(conditions&&typeof conditions==='object'&&Array.isArray(scenarios),'INVALID_TRIAL_PLAN');
  return {series,cohort,agent,model,revision,conditionDigest:fingerprint(conditions),repeat,
    scenarios:scenarios.map(({caseId,topic,initialHistory=[],inputs})=>{
      check(Array.isArray(inputs)&&inputs.every(validText)&&Array.isArray(initialHistory)&&
        initialHistory.every(m=>m&&['assistant','user'].includes(m.role)&&validText(m.content)&&
          Object.keys(m).every(k=>k==='role'||k==='content')),'INVALID_TRIAL_INPUT');
      return {caseId,topic,initialHash:fingerprint(initialHistory),inputs:inputs.map(hash)};
    })};
}

function bind(doc,identity,scenario,position,agent) {
  const root=doc?.spans?.find(s=>!s.parentSpanId),request=root?.metadata?.requestTrace;
  check(request&&doc.traceId===root.traceId&&request.position===position&&!request.evaluation&&
    root.sessionId===identity.sessionId&&root.input===scenario.inputs[position-1]&&
    root.agentId===agent.id&&root.agentVersion===agent.version&&root.agentHash===agent.hash&&
    (!request.total||request.total===scenario.inputs.length),'INVALID_TRIAL_TRACE');
  Object.assign(request,{total:scenario.inputs.length,receiptRequired:true,evaluation:identity.evaluation});
  return doc;
}

const key=id=>'/traces/'+encodeURIComponent(id);
function observation(trace,slot,position) {
  const root=trace?.spans?.find(s=>!s.parentSpanId);
  check(root&&trace.sessionId===slot.sessionId&&trace.evaluation?.position===position,'INVALID_TRIAL_TRACE');
  const node=trace.spans.filter(s=>s.attributes.stage==='delivery')
    .sort((a,b)=>b.attributes.sequence-a.attributes.sequence)[0];
  const message=v=>typeof v==='string'?v:v?.text??v?.content??v?.answer??v?.reply;
  const text=message(node?.output);
  const sent=node?.output?.status==='sent'&&node.status!=='ERROR'&&!node.truncated&&!trace.truncated&&
    validText(text)&&text===message(trace.output);
  return {sent,text,previous:{traceId:trace.traceId,spanId:root.spanId}};
}

// A single operator runs one plan at a time. No shared conversation state,
// model URLs or executable code are accepted by the HTTP service. Reopening
// a plan reads sealed turns first and only invokes missing work.
export async function runTrialPlan({definition,api,openSession,onEvent,onDocument,signal}) {
  const fixed=structuredClone(definition),manifest=trialManifest(fixed);
  signal?.throwIfAborted();
  const plan=await api('/trial-plans',manifest);
  const byId=new Map(fixed.scenarios.map(s=>[s.caseId,s]));
  const planned=fixed.scenarios.reduce((count,s)=>count+s.inputs.length*fixed.repeat,0);
  const observations=[],issues=[];
  let executed=0,judged=0;
  await onEvent?.({type:'plan',plan:structuredClone(plan),planned});
  for(const slot of plan.slots) {
    const {caseId,trial,sessionId,seed,requests}=slot;
    const scenario=byId.get(caseId);
    const initialHistory=scenario.initialHistory??[],history=structuredClone(initialHistory);
    const params={caseId,trial,sessionId,seed};
    const evaluation={series:fixed.series,cohort:fixed.cohort,caseId,topic:scenario.topic,trial,repeat:fixed.repeat,
      origin:'observed',initialHistory,planId:plan.id,seed,conditionDigest:manifest.conditionDigest,judgeDigest:plan.judgeDigest};
    check(requests.every((r,i)=>r.position===i+1),'PARTIAL_TRIAL_HISTORY');
    let agent,previous;
    try {
      for(const [i,input] of scenario.inputs.entries()) {
        signal?.throwIfAborted();
        const position=i+1,fields={...params,position};
        let traceId=requests[i]?.traceId;
        if(!traceId){
          await onEvent?.({type:'start',...fields});
          agent??=await openSession({...params,signal});
          const result=await agent.turn({...fields,previous,input,history:structuredClone(history),signal});
          const doc=bind(structuredClone(result),{sessionId,evaluation},scenario,position,fixed.agent);
          await onDocument?.(structuredClone(doc));
          const saved=await api('/traces',doc);
          check(saved.requests?.length===1&&saved.requests[0].traceId===doc.traceId,'INVALID_TRIAL_TRACE');
          traceId=doc.traceId;
          executed++;
        }
        const trace=await api(key(traceId));
        const obs=observation(trace,slot,position);
        check(trace.input===input&&trace.metadata.requestTrace.evaluation.planId===plan.id,'INVALID_TRIAL_TRACE');
        const {evidenceHash,gates}=trace.evaluation,ref={...fields,traceId};
        previous=obs.previous;
        history.push({role:'user',content:input});
        if(obs.sent){
          history.push({role:'assistant',content:obs.text});
          if(!gates[1].receipt){
            signal?.throwIfAborted();
            await onEvent?.({type:'scoring',...ref});
            try {
              const ballot=await api(key(traceId)+'/judge',{evidenceHash});
              if(!ballot.duplicate)judged++;
            } catch(e) {
              // Never turn transport or ballot errors into a passing grade.
              if(![400,409,429,502,503,504].includes(e.status))throw e;
              const issue={...ref,code:e.code??'JUDGE_UNAVAILABLE'};
              issues.push(issue);
              await onEvent?.({type:'judge_error',...issue});
            }
          }
        }
        observations.push({...ref,evidenceHash});
        await onEvent?.({type:'sealed',...ref,sent:obs.sent,executed,judged,processed:observations.length,planned});
      }
    } finally {await agent?.close?.()}
  }
  // Only read L3 once all later trials can be observed. A valid negative is
  // complete but never a pass. Earlier unknown states are not cached.
  const results=[];
  for(const row of observations){
    signal?.throwIfAborted();
    const {evaluation}=await api(key(row.traceId));
    check(evaluation.evidenceHash===row.evidenceHash,'EVALUATION_BINDING_MISMATCH');
    results.push({...row,complete:evaluation.complete,gates:evaluation.gates.map(g=>({layer:g.layer,status:g.status,reason:g.reason}))});
  }
  return {id:plan.id,planned,executed,judged,issues,results,complete:results.filter(r=>r.complete).length,
    passed:results.filter(r=>r.complete&&r.gates.every(g=>g.status==='passed')).length};
}
