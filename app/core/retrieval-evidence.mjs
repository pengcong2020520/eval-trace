import {evidenceIds,selectionIds,stageOf as stage,usable} from '../observability/lineage.mjs';

export const message = x => typeof x === 'string' ? x :
  [x?.text,x?.content,x?.answer,x?.reply,x?.prompt].find(v=>typeof v==='string') ?? '';
const visible=s=>typeof s==='string'&&s.trim()&&!s.includes('[REDACTED]');

// A parent-child edge alone does not show which retry produced the delivered
// text. Walk explicit data references backwards from that text.
export function evidencePath(spans) {
  const steps=spans.filter(s=>s.parentSpanId).sort((a,b)=>a.attributes.sequence-b.attributes.sequence);
  const last=k=>steps.findLast(s=>stage(s)===k);
  const missing=[];
  const link=(downstream,key,kind)=>{
    if(!downstream)return;
    const value=downstream.input?.[key];
    const ref=steps.find(s=>s.spanId===value&&stage(s)===kind&&usable(s)&&
      s.attributes.sequence<downstream.attributes.sequence);
    if(!ref&&(value!=null||last(kind)))missing.push({stage:kind,spanId:downstream.spanId,field:key});
    return ref;
  };
  const delivery=last('delivery'),sent=usable(delivery)&&delivery.output?.status==='sent'&&visible(message(delivery.output));
  const assemblies=steps.filter(s=>stage(s)==='assemble'&&s.attributes.sequence<delivery?.attributes.sequence);
  const candidates=assemblies.filter(n=>usable(n)&&message(n.output)===message(delivery.output));
  const assembly=delivery?.input?.assemblyId!=null?link(delivery,'assemblyId','assemble'):
    candidates.length===1?candidates[0]:assemblies.length===1?assemblies[0]:undefined;
  if(candidates.length>1&&delivery.input?.assemblyId==null)
    missing.push({stage:'assemble',spanId:delivery.spanId,field:'assemblyId'});
  const delivered=!!(sent&&usable(assembly)&&message(assembly.output)===message(delivery.output));
  if(sent&&!delivered)missing.push({stage:'assemble',spanId:delivery.spanId,field:'delivered_text'});
  const writer=link(assembly,'generationId','generate'),record=link(assembly,'recordId','record');
  const context=link(writer,'context','context');
  const selection=link(context,'selectionId','select');
  return {steps,delivery,assembly,writer,record,context,selection,delivered,missing};
}

// Follow the delivered attempt, even when a later retry exists. A run that
// ended before delivery can still have an observed context and a draft.
// Never borrow a different attempt's context to fill in a missing link.
function retrievalPath(path) {
  if(path.writer||path.assembly?.input?.generationId!=null)return path;
  const {delivery,assembly,steps}=path;
  if(delivery?.input?.assemblyId!=null&&!assembly)return path;
  const before=assembly?.attributes.sequence??delivery?.attributes.sequence??Infinity;
  const prior=kind=>steps.filter(n=>usable(n)&&stage(n)===kind&&n.attributes.sequence<before);
  const linked=(node,field,kind)=>node&&prior(kind).find(n=>n.spanId===node.input?.[field]&&
    n.attributes.sequence<node.attributes.sequence);
  const writers=prior('generate'),writer=writers.at(-1);
  if(delivery?.output?.status==='sent'&&(writers.length!==1||
    message(writer.output)!==message(delivery.output)))return path;
  const context=writer?linked(writer,'context','context'):prior('context').at(-1);
  return {writer,context,selection:linked(context,'selectionId','select')};
}

export function retrieval(path) {
  const {selection,context,writer}=retrievalPath(path);
  if(!context&&!writer)return null;
  const selected=selectionIds(selection),provided=evidenceIds(context?.output?.evidence);
  const cited=evidenceIds(writer?.output?.citations??[]);
  // Absent, masked, malformed and duplicate identifiers cannot prove a
  // mismatch. An explicitly empty context, on the other hand, can.
  const supplied=provided&&new Set(provided);
  const absent=ids=>ids&&supplied?ids.filter(id=>!supplied.has(id)).slice(0,40):null;
  return {selectionId:selection?.spanId,contextId:context?.spanId,writerId:writer?.spanId,
    selected:selected?.length??null,provided:provided?.length??null,cited:cited?.length??null,
    omitted:absent(selected),unsupported:absent(cited)};
}

export function citationCause(r) {
  return {code:'citation_gap',level:'observed',spanId:r.writerId,refs:[r.spanId,r.writerId]};
}

export function citationReport(spans) {
  const r=retrieval(evidencePath(spans));
  if(!r?.contextId)return null;
  return {version:2,spanId:r.contextId,writerId:r.writerId,selected:r.selected,
    provided:r.provided,cited:r.cited,missing:r.unsupported?.slice(0,8)??null};
}
