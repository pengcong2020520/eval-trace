import { usesServiceNotes } from './dialogue.mjs';
import { digest } from '../campaign/ledger.mjs';
import { isDeepStrictEqual } from 'node:util';
import { randomBytes } from 'node:crypto';

// A turn owns its recorder, even when several leads are processed concurrently.
// No raw drafts, gateway headers, prompts, user facts or private Wiki pages.
const stages=['profile','plan','lookup','context','write','validate','policy'];
const rules=new Set(['OUT_OF_SCOPE','UNSAFE_ADVICE','MEDICATION_REVIEW','HAND_BOUNDARY','INSUFFICIENT_EVIDENCE',
  'UNSUPPORTED_CONSTITUTION','MISSING_VISIT_GUIDANCE','UNSOURCED_FOLKLORE','UNGROUNDED_RECORD',
  'REPEATED_MEAL_QUESTION','UNREPORTED_INTAKE','UNSUPPORTED_QUOTE','UNSUPPORTED_SEQUENCE']);
export const traceKey=(run,lead)=>digest([run,lead]).slice(0,32);
export const spanKey=(parent,stage,attempt=1)=>digest([parent,stage,attempt]).slice(0,16);
const parts=['scope','fulltext','rank','screen','select'];
export function recorder(start=performance.now(),traceId=randomBytes(16).toString('hex'),turn) {
  const spans=[];
  const tree={traceId,root:spanKey(traceId,turn),nodes:[]};
  const count={};
  let pending;
  const now=()=>Math.round(performance.now()-start);
  const next=stage=>spanKey(tree.root,stage,(count[stage]||0)+1);
  // Synchronous boundaries inside the profile reader and the Wiki tool.
  // Keep microseconds for sub-ms operations. Never retain their payloads.
  function close(status,at){
    if(!pending) return;
    pending.durationUs=at-pending.offsetUs;
    pending.status=status;
    pending=null;
  }
  function phase(stage){
    const at=Math.round((performance.now()-start)*1000);
    close('ok',at);
    const parent=tree.nodes.at(-1);
    pending={stage,spanId:spanKey(parent.spanId,stage),parentSpanId:parent.spanId,offsetUs:at};
    parent.children.push(pending);
  }
  function run(stage,fn){
    const spanId=next(stage);
    count[stage]=(count[stage]||0)+1;
    tree.nodes.push({stage,spanId,parentSpanId:tree.root,children:[]});
    const offsetMs=now();
    const done=(status,value)=>{
      close(status,Math.round((performance.now()-start)*1000));
      const rule=stage==='policy' && status==='ok' && value;
      spans.push({stage,offsetMs,durationMs:now()-offsetMs,status:rule?'blocked':status,...(rule?{rule}:{})});
      if(status==='error') throw value;
      return value;
    };
    let value;
    try{value=fn();}catch(e){return done('error',e);}
    return value?.then ? value.then(v=>done('ok',v),e=>done('error',e)) : done('ok',value);
  }
  return {start,spans,run,tree,phase,next};
}

const invalid=()=>{throw Error('INVALID_CONSULTATION_SPANS');};
const valid=n=>Number.isSafeInteger(n)&&n>=0;
// Validate the ID namespace against the importer-owned run, lead and job,
// independently of the reported search. Old recordings had flat spans only.
export function checkTree(tree,traceId,turn,spans,profile) {
  const root=spanKey(traceId,turn),counts={};
  if(!tree || !Array.isArray(tree.nodes) || tree.nodes.length!==spans.length) invalid();
  const nodes=spans.map(({stage,offsetMs,durationMs,status},i)=>{
    const attempt=counts[stage]=(counts[stage]||0)+1;
    const spanId=spanKey(root,stage,attempt),rows=tree.nodes[i]?.children;
    if(!Array.isArray(rows)) invalid();
    const order=stage==='lookup'?parts:stage==='profile'?
      [...(rows[0]?.stage==='probe'?['probe']:[]),...(profile.local?[]:['preset'])]:[];
    if(rows.length>order.length || (status==='ok' && rows.length!==order.length)) invalid();
    let end=offsetMs*1000-500;
    const children=rows.map((r,j)=>{
      if(!r || !valid(r.offsetUs)||!valid(r.durationUs)||r.offsetUs<end) invalid();
      end=r.offsetUs+r.durationUs;
      if(end>(offsetMs+durationMs)*1000+500) invalid();
      return {stage:order[j],spanId:spanKey(spanId,order[j]),parentSpanId:spanId,
        offsetUs:r.offsetUs,durationUs:r.durationUs,status:j===rows.length-1?status:'ok'};
    });
    return {stage,spanId,parentSpanId:root,children};
  });
  if(!isDeepStrictEqual(tree,{traceId,root,nodes})) invalid();
  return tree;
}
// Imported wall times are provider-side observations, not proof of latency.
// The order must agree with the route, retry receipts and actual decision.
export function checkSpans(model) {
  const {piSpans:rows,input,elapsedMs,rejected,error}=model;
  const {profile,search}=input.retrieval;
  const lookup=!profile.local && !usesServiceNotes(input,profile);
  const draft=['context','write','validate','policy'];
  const expected=['profile',...(lookup?['plan','lookup']:[]),...(profile.local?['validate','policy']:draft),
    ...(rejected.length?draft:[])];
  if(!Array.isArray(rows)||!rows.length||rows.length>expected.length||!valid(elapsedMs)) invalid();
  let end=0;
  for(const [i,row] of rows.entries()){
    if(!row || !stages.includes(row.stage) || row.stage!==expected[i] ||
       !valid(row.offsetMs)||!valid(row.durationMs)||row.offsetMs<end ||
       !['ok','blocked','error'].includes(row.status) ||
       (row.status==='error' && (!error || i!==rows.length-1)) ||
       (row.status==='blocked' && (row.stage!=='policy' || !rules.has(row.rule))) ||
       Object.keys(row).sort().join()!==(row.status==='blocked'?'durationMs,offsetMs,rule,stage,status':'durationMs,offsetMs,stage,status')) invalid();
    end=row.offsetMs+row.durationMs;
    if(end>elapsedMs+1) invalid();
  }
  const blocked=rows.filter(s=>s.status==='blocked');
  const terminal=error?.code==='ACQUISITION_DRAFT_REJECTED';
  if(!error && (rows.length!==expected.length || rows.at(-1).status!=='ok') ||
     terminal && (rows.at(-1).status!=='blocked'||rejected.length!==1) ||
     rejected.length>1 || blocked.length!==rejected.length+Number(terminal) ||
     rejected.some((r,i)=>r.issue!==blocked[i].rule) ||
     Boolean(search)!==rows.some(s=>s.stage==='lookup'&&s.status==='ok')) invalid();
  return rows;
}

// Only the locally recomputed audit may supply ranking and eligibility.
// An uncited candidate is not evidence that the final answer is incorrect.
export function traceView(input,{audit,spans,citations=[],error,previousIssue,delivery}) {
  const {profile:p,search,evidence}=input.retrieval;
  const route=p.local?'local':usesServiceNotes(input,p)?'service':'wiki';
  const findings=[];
  const info=(code,stage,details={})=>findings.push({code,stage,...details});
  const sent=route!=='local' && (spans?spans.some(s=>s.stage==='write'):!!search||!!citations.length);
  const context=sent ? evidence.map(({id,title,line,page,source})=>({id,title,
    ...(line?{source,line}:{}),...(page?{page}:{}),cited:citations.includes(id)})) : [];
  const failures=(spans||[]).filter(s=>s.status!=='ok');
  for(const s of failures) info(s.status==='blocked'?'draft_blocked':'stage_error',s.stage,
    {attempt:spans.slice(0,spans.indexOf(s)+1).filter(t=>t.stage===s.stage).length,...(s.rule?{rule:s.rule}:{})});
  if(!spans && rules.has(previousIssue)) info('draft_blocked','policy',{attempt:1,rule:previousIssue});
  if(error && !failures.some(s=>s.status==='error') && !(spans?.at(-1)?.status==='blocked'))
    info(error==='ACQUISITION_DRAFT_REJECTED'?'unrecorded_rejection':'unrecorded_error','unknown');
  if(route==='wiki' && audit){
    if(!audit.shortlist && audit.screened===0 && audit.scored) info('all_filtered','selection');
    else if(!audit.shortlist) info('no_matches','lookup');
    else if(!audit.eligible) info('all_filtered','selection');
    else if(!audit.selected) info('anchors_only','selection');
    const focus=audit.terms[0];
    if(focus && !focus.selected.length){
      const code=focus.eligibleRank?'rank_cutoff':focus.firstRank?'focus_filtered':'focus_not_recalled';
      info(code,focus.firstRank?'selection':'lookup',{term:focus.term,rank:focus.eligibleRank||focus.firstRank});
    }
    if(!error && citations.length && audit.selected && !context.some(c=>c.cited&&c.page))
      info('wiki_uncited','write');
    if(context.some(c=>c.id==='insufficient')) info('insufficient_evidence','context');
  }
  return {source:spans?'recorded':'replayed',route,topic:p.topic,
    facts:p.needs.filter(f=>f.topic===p.topic).length,recalled:p.recall?.earlier.length||0,
    ...(search?{query:search.query,revision:search.revision}:{}),audit:audit??null,context,
    spans:spans??[],delivery,findings};
}
