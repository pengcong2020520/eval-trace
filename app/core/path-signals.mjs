import {hash} from './contracts.mjs';
import {message} from './badcase-analysis.mjs';
import {replayPlan} from './trace-replay.mjs';
import {evidenceIds,selectionIds,sameIds,stageOf,usable} from '../observability/lineage.mjs';

// Keep the historical inference outside evidencePath. A content match must
// never become a writable link or make a transform eligible for promotion.
export function knowledgeLink(path){
  const {steps,selection,context,writer,delivered}=path;
  if(!context||!writer||!delivered)return null;
  const used=evidenceIds(context.output?.evidence),consumed=evidenceIds(writer.input?.evidence);
  const prior=steps.filter(s=>stageOf(s)==='select'&&s.attributes.sequence<context.attributes.sequence);
  if(!prior.length&&context.input?.selectionId==null)return null;
  const base={contextId:context.spanId,writerId:writer.spanId,provided:used?.length??null};
  if(context.input?.selectionId!=null){
    if(!selection)return {...base,state:'broken'};
    const picked=selectionIds(selection);
    const mismatch=(writer.input?.evidence!=null&&!sameIds(used,consumed))||
      (picked&&used&&!sameIds(picked,used));
    return {...base,spanId:selection.spanId,state:mismatch?'conflict':'explicit',selected:picked?.length??null};
  }
  if(!used?.length||!sameIds(used,consumed))return {...base,state:'unbound'};
  const matches=prior.filter(s=>usable(s)&&sameIds(selectionIds(s),used));
  if(matches.length!==1)return {...base,state:matches.length?'ambiguous':'unbound'};
  const [match]=matches,plan=replayPlan(match);
  if(!plan||plan.reason||plan.operator!=='select')return {...base,state:'unverified'};
  return {...base,state:'content_match',spanId:match.spanId,selected:used.length,diagnosticOnly:true};
}

export function quoteSources(path,panel){
  const {assembly,delivery,writer,record,delivered}=path;
  if(!panel||!delivered||panel.spanId!==delivery.spanId)return [];
  const body=message(assembly.output),local=assembly.output?.local;
  const raw=message(writer?.output),part=message(record?.output);
  const prefix=local?.prefix??'',suffix=local?.suffix??'';
  const wrapper=raw&&typeof prefix==='string'&&typeof suffix==='string'&&prefix+raw+suffix===body;
  return panel.evidence.map(({quote})=>{
    const at=body.indexOf(quote),end=at+quote.length;
    if(at<0||body.lastIndexOf(quote)!==at)return {state:'ambiguous'};
    const within=(frag,start)=>!!frag&&at>=start&&end<=start+frag.length;
    if((wrapper&&within(raw,prefix.length))||raw===body)
      return {state:'generate',spanId:writer.spanId};
    if(wrapper&&(end<=prefix.length||at>=prefix.length+raw.length)){
      if(part&&body.indexOf(part)===body.lastIndexOf(part)&&body.includes(part)&&within(part,body.indexOf(part)))
        return {state:'record',spanId:record.spanId};
      return {state:'assemble',spanId:assembly.spanId};
    }
    return {state:'delivery',spanId:delivery.spanId};
  });
}

export function reproducedFinding(path,report,results){
  if(!path.delivered||!path.record)return null;
  const failures=(report.independent??[]).filter(c=>c.source==='rule'&&c.kind==='retain'&&!c.passed);
  const result=results.find(s=>s.kind==='local'&&s.verifiedBaseline&&s.status==='locally_fixed'&&
    s.spanId===path.record.spanId&&s.operator==='tail'&&s.before.text===message(path.delivery.output)&&
    failures.some(c=>s.fixed.includes(c.id)&&!s.before.text.includes(c.phrase)&&s.after.text.includes(c.phrase)));
  if(!result)return null;
  return {code:'record_truncated',stage:'record',level:'reproduced',origin:'isolated_replay',
    sequence:path.record.attributes.sequence,spanId:path.record.spanId,studyId:result.id};
}

export function contextSignal(path){
  const value=path.context?.output?.guidance;
  if(!path.delivered||typeof value!=='string'||!value.trim()||value.includes('[REDACTED]'))return null;
  return {spanId:path.context.spanId,digest:hash(value),level:'hypothesis'};
}
