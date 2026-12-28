import {evidenceIds} from '../observability/lineage.mjs';

// Evidence about a delivered answer, never a judgment that its claims are true.
// A retrieval hit alone does not count as an answer, even on a successful trace.
export function answerEvidence({path}){
  const {writer,context,delivery,assembly,delivered}=path;
  if(!writer||!context||!delivered||!context.input?.lookup)return null;
  const lookup=path.steps.find(n=>n.spanId===context.input.lookup&&n.attributes.stage==='lookup'&&
    n.attributes.sequence<context.attributes.sequence&&!n.truncated&&n.status!=='ERROR');
  if(!lookup)return null;
  const request=lookup.output??{},excerpts=context.output?.passages;
  if(!Array.isArray(excerpts)||!Array.isArray(request.ids))return null;
  const ids=evidenceIds(writer.input?.evidence),retrieved=evidenceIds(request.ids);
  const sources=evidenceIds(writer.output?.citations??[]);
  // Passage-only traces predate the explicit evidence list. When both are
  // present a textual match cannot override a contradictory supplied ID.
  const supplied=context.output.evidence===undefined?ids:evidenceIds(context.output.evidence);
  const text=writer.output?.text,quote=writer.output?.quote;
  const {prefix='',suffix=''}=assembly.output?.local??{};
  const bound=typeof text==='string'&&text.trim()&&prefix+text+suffix===delivery.output?.text;
  const match=Array.isArray(sources)&&sources.length===1?excerpts.filter(e=>e?.id===sources[0]):[];
  const id=match.length===1?match[0].id:null;
  const linked=id&&retrieved?.includes(id)&&supplied?.includes(id)&&ids?.includes(id);
  const found=linked&&typeof quote==='string'&&quote.trim().length>=3&&!quote.includes('[REDACTED]')&&
    typeof match[0].text==='string'&&match[0].text.includes(quote);
  const state=!bound?'unbound':sources?.length===0?'no_citation':!linked?'source_mismatch':
    !found?'quote_mismatch':'quote_verified';
  return {state,task:typeof context.output.task==='string'?context.output.task:undefined,lookupId:lookup.spanId,contextId:context.spanId,
    writerId:writer.spanId,deliveryId:delivery.spanId,sourceId:linked?id:null,quote:found?quote:null,
    retrieved:request.ids.length,provided:excerpts.length,admission:'diagnostic_only'};
}
