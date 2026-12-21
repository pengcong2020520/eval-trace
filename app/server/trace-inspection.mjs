import { spanKey } from '../eval/acquisition/tcm/trace.mjs';
import { agentStability } from './acquisition-stability.mjs';

// Each verdict has a different unit. A judge retry never improves the number
// of agent trials, and a missing receipt must never look like a delivered draft.
export function journeyQuality(db,journeyId,evidence,diagnostics) {
  const criteria=diagnostics.attempts.flatMap(a=>a.criteria||[]);
  const disputed=[...new Set([...diagnostics.disagreements,...diagnostics.cross.disagreements])];
  const full=criteria.filter(c=>c.score===1).length;
  const l2=!criteria.length?'missing':disputed.length?'disputed':full<criteria.length?'review':
    diagnostics.unavailable?'incomplete':'full';
  const stability=agentStability(db,journeyId,true);
  return {
    l1:{passed:evidence.l1Passed??null,checks:evidence.checks||[],reasons:evidence.reasons||[]},
    l2:{status:l2,full,total:criteria.length,disputed,unavailable:diagnostics.unavailable,admission:diagnostics.admission},
    l3:{...stability,missing:Math.max(0,3-stability.trials)}
  };
}

function turnIO(e,i){
  const step=e.steps[i],events=e.timeline;
  const start=events.findIndex(v=>v.id===step.execution?.startedEvent);
  const before=i?events.findIndex(v=>v.id===e.steps[i-1].eventId):-1;
  const end=start<0?events.findIndex(v=>v.id===step.eventId):start;
  const inbound=events.slice(before+1,Math.max(0,end))
    .filter(v=>['customer.message','channel.private_joined','source.collected'].includes(v.kind));
  const posts=i?[]:e.messages.filter(m=>m.kind==='post').map(m=>m.text);
  const question=[...posts,...inbound.filter(v=>v.kind==='customer.message').map(v=>v.text)].filter(Boolean).join('\n');
  const joined=inbound.some(v=>v.kind==='channel.private_joined');
  const receipt=events.find(v=>v.parent===step.eventId && ['channel.message_sent','agent.stop_contact'].includes(v.kind)
    && (!step.pipeline?.receipt || v.id===step.pipeline.receipt));
  const sent=receipt?.kind==='channel.message_sent';
  const origin=posts.length?'post':question?'message':joined?'joined':'trigger';
  // This is a literal coverage check, not a medical assessment or an
  // inference about information the user never provided.
  const profile=step.retrieval?.profile;
  const records=profile?.observations?.length?profile.observations:profile?.needs?.filter(f=>f.topic===profile.topic)||[];
  const sourceTexts=[...e.messages.filter(m=>m.kind==='post').map(m=>m.text),
    ...events.slice(0,Math.max(0,end)).filter(v=>v.kind==='customer.message').map(v=>v.text)];
  const supported=records.filter(f=>f.value && sourceTexts.some(t=>t?.includes(f.value))).length;
  return {question,joined,inputKind:origin,coverage:{supported,total:records.length},
    sourceIds:inbound.map(v=>v.id),receipt:receipt?.id,
    answer:sent?receipt.text:null,system:sent && receipt.type==='handoff_notice',
    delivery:sent?'sent':receipt?'stopped':step.failed?'withheld':'unconfirmed'};
}

export function inspectStep(traceId,e,i) {
  const step=e.steps[i],p=step.pipeline,tree=p?.tree;
  const root=tree?.root || spanKey(traceId,step.execution?.startedEvent||step.eventId);
  const io=turnIO(e,i),nodes=[],count={};
  const add=(stage,source,detail={})=>{
    const attempt=count[stage]=(count[stage]||0)+1;
    const spanId=spanKey(root,stage,attempt);
    nodes.push({stage,attempt,spanId,parentSpanId:root,source,...detail});
    return spanId;
  };
  add('input','event',{status:io.sourceIds.length?'ok':'unknown'});
  // Old runs have timings for the tool but not for its internals. Reconstruct
  // only the audited boundaries and give them stable IDs, never durations.
  const recorded=p?.spans||[];
  const steps=recorded.length?recorded:p?.audit?[{stage:'lookup'}]:[];
  for(const [index,s] of steps.entries()){
    const n=tree?.nodes[index];
    const parentSpanId=add(s.stage,n?'native':recorded.length?'recorded':'audit',{
      status:s.status||'unknown',offsetMs:s.offsetMs,durationMs:s.durationMs,rule:s.rule,
      ...(n?{spanId:n.spanId,parentSpanId:n.parentSpanId}:{})});
    if(n){
      for(const child of n.children) nodes.push({...child,source:'native'});
    } else if(s.stage==='lookup' && p.audit) {
      for(const stage of [...(p.audit.scope?['scope']:[]),'fulltext','rank','screen','select'])
        nodes.push({stage,parentSpanId,spanId:spanKey(parentSpanId,stage),source:'audit',status:'unknown'});
    }
  }
  add('delivery','event',{status:io.receipt?'ok':step.failed?'error':'unknown'});
  return {root,origin:tree?'native':'reconstructed',...io,nodes};
}

export function qualityPreview(traceId,e,i,gates){
  const io=inspectStep(traceId,e,i),p=e.steps[i].pipeline;
  return {question:io.question.slice(0,128),answer:io.answer?.slice(0,128),delivery:io.delivery,system:io.system,joined:io.joined,
    ids:[io.root,...io.nodes.map(n=>n.spanId),...io.sourceIds,io.receipt,e.steps[i].execution?.startedEvent,...(p?.context||[]).map(c=>c.id)].filter(Boolean),
    unsupported:io.coverage.total-io.coverage.supported,trialKey:gates.l3.runs?.[0]?.traceId||traceId,
    l1:gates.l1.passed,l2:gates.l2.status,trials:gates.l3.trials,successes:gates.l3.successes,
    ...(p?.audit?{query:p.query,selected:p.audit.selected,cited:p.context.filter(c=>c.page&&c.cited).length}:{})};
}
