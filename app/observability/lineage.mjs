// The same contract runs before SDK export and after HTTP normalization.
const inputs={
  context:{selectionId:'select'},
  generate:{context:'context'},
  assemble:{generationId:'generate',recordId:'record'},
  delivery:{assemblyId:'assemble'}
};
export const stageOf=s=>s?.attributes?.stage;
export const usable=s=>!!s&&!s.truncated&&s.status!=='ERROR';
const visible=id=>typeof id==='string'&&id.trim()&&!id.includes('[REDACTED]');
export function evidenceIds(items){
  if(!Array.isArray(items))return null;
  const ids=items.map(v=>v?.id??v);
  return ids.every(visible)&&new Set(ids).size===ids.length?ids:null;
}
export function selectionIds(node){
  const ids=evidenceIds(node?.output?.ids),cards=evidenceIds(node?.output?.cards??[]);
  return ids&&cards?evidenceIds([...ids,...cards]):null;
}
export const sameIds=(a,b)=>!!(a&&b&&a.length===b.length&&a.every((id,i)=>id===b[i]));
const text=x=>typeof x==='string'?x:x?.text;
export function linkedInput(stage,input,from,spans){
  if(from===undefined)return input;
  if(!from||typeof from!=='object'||Array.isArray(from)||
    input!=null&&(typeof input!=='object'||Array.isArray(input)))throw Error('INVALID_LINEAGE');
  const value={...input};
  for(const [field,source] of Object.entries(from)){
    if(!Object.hasOwn(inputs,stage)||!Object.hasOwn(inputs[stage],field)||
      !spans.includes(source)||!usable(source)||stageOf(source)!==inputs[stage][field]||
      value[field]!=null&&value[field]!==source.spanId)throw Error('INVALID_LINEAGE');
    value[field]=source.spanId;
  }
  return value;
}

export function validateLineage(steps,output){
  const prior=new Map(),seen=new Set();
  for(const node of steps){
    const stage=stageOf(node);
    if(!usable(node)){
      if(stage==='delivery'&&node.output?.status==='sent')return false;
      continue;
    }
    if(Object.hasOwn(inputs,stage)&&!(stage==='delivery'&&node.output?.status!=='sent')){
      for(const [field,kind] of Object.entries(inputs[stage])){
        const id=node.input?.[field];
        if(id==null&&!seen.has(kind))continue;
        const source=prior.get(id);
        if(!source||stageOf(source)!==kind)return false;
        if(kind==='select'){
          const picked=selectionIds(source),used=evidenceIds(node.output?.evidence);
          if(!picked||!used||!sameIds(picked,used))return false;
        }
        if(kind==='context'&&node.input?.evidence!=null&&
          !sameIds(evidenceIds(source.output?.evidence),evidenceIds(node.input.evidence)))return false;
        if(kind==='assemble'&&(!visible(text(node.output))||text(node.output)!==text(source.output)||
          text(node.output)!==text(output)))return false;
      }
      if(stage==='delivery'&&seen.has('generate')&&!node.input?.assemblyId)return false;
      if(stage==='generate'&&seen.has('select')&&!node.input?.context)return false;
    }
    seen.add(stage);prior.set(node.spanId,node);
  }
  return true;
}
