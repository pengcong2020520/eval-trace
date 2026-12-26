import {evaluateL1Assertions} from '../eval/l1-assertions.mjs';
import {hash,isObject,json,reject} from './contracts.mjs';
import {evidencePath} from './cause-evidence.mjs';
import {diagnoseRequest} from './trace-diagnosis.mjs';
import {message} from './badcase-analysis.mjs';
import {replaySpan} from './trace-replay.mjs';

const clean=v=>typeof v==='string'&&!v.includes('[REDACTED]')&&v.length<=32768;
const equal=(a,b)=>json(a)===json(b);
const texts=v=>v?.map(i=>[i?.id,i?.text]);
function compose(span,values) {
  if(span?.attributes.operator!=='compose'||!Array.isArray(span.input?.parts)||
    !span.input.parts.length||span.input.parts.length>64)return;
  let result='';
  for(const part of span.input.parts) {
    if(!isObject(part)||Object.keys(part).length!==1)return;
    const text=Object.hasOwn(part,'text')?part.text:values.get(part.spanId);
    if(!clean(text)||result.length+text.length>32768)return;
    result+=text;
  }
  return result;
}

// Only deterministic transforms run here. Captured programs, expressions,
// external tools and URLs are never executed, even in operator metadata.
function gather(context,selected) {
  if(context?.attributes.operator!=='gather')return;
  const {documents,separator='\n'}=context.input??{};
  if(!Array.isArray(documents)||documents.length>256||!clean(separator)||separator.length>16)return;
  const map=new Map();
  for(const doc of documents){
    if(!clean(doc?.id)||!clean(doc.text)||map.has(doc.id))return;
    map.set(doc.id,{id:doc.id,text:doc.text});
  }
  const evidence=selected.map(id=>map.get(id));
  if(evidence.includes(undefined))return;
  const prepared=evidence.map(e=>e.text).join(separator);
  if(clean(prepared))return {prepared,evidence};
}

function selectDownstream(path,probe,steps) {
  const {selection,context,writer,assembly}=path;
  if(selection?.spanId!==probe.spanId)return {stop:'missing_link'};
  const before=gather(context,probe.before.ids),after=gather(context,probe.after.ids);
  if(!before||!after)return {stop:'opaque_context'};
  if(!Array.isArray(context.output?.evidence)||!equal(texts(before.evidence),texts(context.output.evidence))||
    before.prepared!==context.output.prepared)return {stop:'baseline_mismatch'};
  steps.push({spanId:context.spanId,stage:'context',changed:!equal(before,after)});
  const write=source=>compose(writer,new Map([[context.spanId,source.prepared]]));
  if(!writer||writer.attributes.operator!=='compose')return {stop:'model_required'};
  const a=write(before),b=write(after);
  if(!clean(a)||!clean(b)||a!==message(writer.output))return {stop:'baseline_mismatch'};
  steps.push({spanId:writer.spanId,stage:'generate',changed:a!==b});
  if(assembly?.attributes.operator!=='compose')return {stop:'opaque_assembly'};
  const render=value=>compose(assembly,new Map([[writer.spanId,value]]));
  return {before:render(a),after:render(b)};
}

function recordDownstream(path,probe) {
  const {assembly,record,writer}=path;
  if(record?.spanId!==probe.spanId||!assembly)return {stop:'missing_link'};
  const before=probe.before.text,after=probe.after.text;
  if(!clean(before)||!before||!clean(after))return {stop:'missing_evidence'};
  // A writer that consumed this record would have to run again. Freezing
  // that writer would sever a causal edge and could invent an improvement.
  const reads=(node,span)=>Array.isArray(node?.input?.parts)&&node.input.parts.some(p=>p?.spanId===span.spanId);
  const depends=writer?.input?.recordId===record.spanId||reads(writer,record)||
    path.context?.input?.recordId===record.spanId||reads(path.context,record);
  if(depends)return {stop:'model_required'};
  if(assembly.attributes.operator==='compose'){
    if(!reads(assembly,record))return {stop:'missing_link'};
    const render=value=>compose(assembly,new Map([[record.spanId,value],...(writer?[[writer.spanId,message(writer.output)]]:[])]));
    return {before:render(before),after:render(after),frozenWriter:!!writer&&reads(assembly,writer)};
  }
  // An explicitly linked local wrapper may be reconstructed with a frozen
  // model answer, but only when the source is uniquely identified.
  const local=assembly.output?.local;
  if(!isObject(local)||!writer)return {stop:'opaque_assembly'};
  const fixed=message(writer.output),{prefix='',suffix=''}=local;
  if(!clean(prefix)||!clean(suffix)||!clean(fixed)||!fixed||fixed.includes(before)||
      prefix.split(before).length+suffix.split(before).length!==3)return {stop:'ambiguous_wrapper'};
  const render=value=>prefix.replace(before,()=>value)+fixed+suffix.replace(before,()=>value);
  return {before:render(before),after:render(after),frozenWriter:true};
}

export function executableChecks(trace,analysis) {
  const rules=[],unverified=[];
  for(const c of analysis.checks) {
    if(!c.rule||!clean(c.rule.value)||c.passed==null){unverified.push(c.id);continue;}
    rules.push({id:c.id,label:c.label,rule:c.rule});
  }
  for(const c of trace.report.independent??[]) {
    if(c.source!=='rule'||!clean(c.phrase)){unverified.push(c.id);continue;}
    rules.push({id:c.id,label:c.label,rule:{kind:c.kind,value:c.phrase}});
  }
  if(trace.active&&trace.regressionId)rules.push({id:trace.regressionId,assertions:trace.active});
  return {rules,unverified};
}
export function scoreText(text,rules) {
  return rules.map(({rule,assertions,id,label})=>({id,label,passed:rule?
    text.includes(rule.value)===(rule.kind==='retain'):
    evaluateL1Assertions(assertions,{job:{status:'completed'},replyText:text}).pass}));
}

function compareText(base,before,after,checks) {
  const old=scoreText(before,checks.rules),next=scoreText(after,checks.rules);
  const fixed=old.filter((v,i)=>!v.passed&&next[i].passed).map(v=>v.id);
  const regressions=old.filter((v,i)=>v.passed&&!next[i].passed).map(v=>v.id);
  const status=regressions.length?'regressed':before===after?'unchanged':!next.length?'no_oracle':
    next.some(c=>!c.passed)?'still_failed':fixed.length?'locally_fixed':'preserved';
  return {...base,status,before:{text:before,checks:old},after:{text:after,checks:next},
    pending:checks.unverified,fixed,regressions};
}

export function loadStudy(trace) {
  const analysis=diagnoseRequest(trace.spans,trace.metadata),path=evidencePath(trace.spans);
  return {trace,analysis,path,checks:executableChecks(trace,analysis)};
}
export function intervene(study,change) {
  const {path,trace,checks}=study;
  const span=path.steps.find(n=>n.spanId===change.spanId);
  if(!span)reject(409,'REPLAY_NOT_VERIFIABLE');
  const probe=replaySpan(span,change);
  const steps=[{spanId:span.spanId,stage:span.attributes.stage,changed:probe.changed}];
  const base={kind:'local',admission:'diagnostic_only',externalCalls:0,spanId:span.spanId,steps,
    field:probe.field,operator:probe.operator,original:probe.original,value:probe.value,
    verifiedBaseline:true,added:probe.added,removed:probe.removed,inputDigest:probe.inputDigest};
  const stop=reason=>({...base,status:'stopped',reason});
  if(probe.operator==='containsAny')return {...base,status:'control_probe',control:[probe.before.passed,probe.after.passed]};
  if(!probe.changed)return {...base,status:'unchanged'};
  if(!trace.trusted||!path.delivered||trace.report.flags.includes('incomplete'))return stop('missing_evidence');
  const matches=path.steps.filter(n=>n.attributes.stage==='assemble'&&n.attributes.sequence<path.delivery.attributes.sequence&&
    message(n.output)===message(path.delivery.output));
  if(!path.delivery.input?.assemblyId&&matches.length!==1)return stop('missing_link');
  const assembly=probe.operator==='tail'?recordDownstream(path,probe):selectDownstream(path,probe,steps);
  if(assembly.stop)return stop(assembly.stop);
  const {before,after}=assembly;
  if(!clean(before)||before!==message(path.delivery.output)||before!==message(trace.output))return stop('baseline_mismatch');
  if(!clean(after)||!after.trim())return stop('empty_result');
  steps.push({stage:'assemble',spanId:path.assembly.spanId,changed:before!==after});
  // No policy verdict or model score from the original turn is carried over.
  const result=compareText(base,before,after,checks);
  const opaque=path.steps.filter(n=>['judge','policy'].includes(n.attributes.stage));
  return {...result,skipped:opaque.map(n=>n.spanId),frozenWriter:!!assembly.frozenWriter,
    outputDigest:hash(after)};
}

export function importedStudies(study) {
  const {path,analysis}=study;
  return analysis.contrasts.map(c=>{
    const bound=c.writerId===path.writer?.spanId&&path.delivered;
    const comparable=bound&&!!c.reported;
    const valid=comparable&&c.outcome!=='unverified'&&c.before?.text===message(path.writer.output);
    const overlap=analysis.checks.filter(k=>k.passed===false&&c.criteria?.includes(k.id)).map(k=>k.id);
    return {kind:'paired_generation',admission:'diagnostic_only',externalCalls:0,spanId:c.spanId,
      field:c.field,writerId:c.writerId,reported:c.reported,status:valid?c.outcome:'unverified',
      reason:!valid?c.reason??'missing_link':undefined,criteria:c.criteria,overlap,
      before:comparable?c.before:undefined,after:comparable?c.after:undefined,
      baselineMatches:!!(valid&&c.before?.text===message(path.writer.output))};
  });
}
