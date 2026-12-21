import type { Span } from './types';

const time=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
function interval(s:Span) {
  if(s.attributes?.['timing.unavailable']||!time(s.startMs))return null;
  const end=s.endMs??(time(s.elapsedMs)?s.startMs+s.elapsedMs:null);
  return time(end)&&end>=s.startMs?{start:s.startMs,end,ms:end-s.startMs}:null;
}
export function organize(spans:Span[]) {
  const groups=new Map<number,number[]>(),ids=new Map<string,number>();
  const entries=spans.map((span,index)=>{
    if(span.spanId)ids.set(span.spanId,ids.has(span.spanId)?-1:index);
    return {span,index,range:interval(span),reason:''};
  });
  const roots:number[]=[];
  for(const entry of entries){
    const {span,index}=entry;
    const owner=span.parentSpanId?ids.get(span.parentSpanId):undefined;
    if(owner==null||owner===-1||owner===index){
      if(span.parentSpanId)entry.reason=owner===-1?'Parent ambiguous':owner===index?'Cyclic parent':'Parent not retained';
      roots.push(index);continue;
    }
    const parent=entries[owner].range,child=entry.range;
    if(parent&&child&&(parent.start>child.start||parent.end<child.end))entry.reason='Outside parent interval';
    const siblings=groups.get(owner)??[];
    siblings.push(index);groups.set(owner,siblings);
  }
  const order=(a:number,b:number)=>(entries[a].range?.start??Infinity)-(entries[b].range?.start??Infinity)||a-b;
  const result:{span:Span;depth:number;index:number;broken:boolean;children:boolean;note:string}[]=[];
  const seen=new Set<number>();
  // Disconnected cycles and missing parents can arrive in partial OTLP batches.
  for (const root of [...roots.sort(order),...entries.keys()]) {
    const stack=[{index:root,depth:0}];
    while(stack.length) {
      const current=stack.pop()!;
      const {index,depth}=current;
      if(seen.has(index))continue;
      seen.add(index);
      const {span,reason}=entries[index];
      const group=(groups.get(index)??[]).sort(order);
      const note=!depth&&span.parentSpanId&&!reason?'Cyclic parent':reason;
      result.push({...current,span,broken:!!note,note,children:group.some(child=>!seen.has(child))});
      for(let i=group.length-1;i>=0;i--)stack.push({index:group[i],depth:depth+1});
    }
  }
  return result;
}
export function visible(nodes:ReturnType<typeof organize>,hidden:Set<string>) {
  let depth=Infinity;
  return nodes.filter(({span,depth:level})=>{
    if (level>depth)return false;
    depth=hidden.has(span.spanId)?level:Infinity;
    return true;
  });
}
export function domain(spans:Span[]) {
  let first=Infinity,last=-Infinity;
  for (const s of spans) {
    const value=interval(s);
    if(value){first=Math.min(first,value.start);last=Math.max(last,value.end);}
  }
  return {first,length:Math.max(0,last-first)};
}
export function segments(s:Span,bounds:ReturnType<typeof domain>) {
  const value=interval(s);
  if(!value||!isFinite(bounds.first))return null;
  const scale=100/Math.max(1,bounds.length);
  const x=(value.start-bounds.first)*scale,w=value.ms*scale;
  const ttft=time(s.ttftMs)&&s.ttftMs<=value.ms?s.ttftMs:null;
  const pre=ttft==null?0:ttft*scale;
  const decode=ttft==null||!time(s.decodeMs)?0:Math.min(w-pre,s.decodeMs*scale);
  return {x,w,pre,decode:Math.max(0,decode)};
}
