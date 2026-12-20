import { readFileSync,writeFileSync } from 'node:fs';
import { join,resolve,dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { digest } from '../campaign/ledger.mjs';
import { resolveReview,reviewRequest,reviewPolicy } from './review.mjs';
import { validateDiagnostic } from '../diagnose.mjs';

export function localEndpoint(host){
  const u=new URL(host);
  if(u.protocol!=='http:' || u.hostname!=='127.0.0.1' || u.username || u.password ||
     u.pathname!=='/' || u.search || u.hash || !u.port) throw Error('LOCAL_JUDGE_LOOPBACK_REQUIRED');
  return u.origin;
}
export async function independentReview(file,host,model='qwen3:8b-local'){
  const base=localEndpoint(host);
  const bytes=readFileSync(file,'utf8'), report=JSON.parse(bytes);
  if(!report.runId?.endsWith('-journey-review') || report.status!=='completed' || !report.cases.length ||
    report.cases.some(c=>c.input.campaign?.service!=='tcm-consultation'||c.input.campaign.simulation_only!==true||
      c.artifact?.decision?.reviewVersion!==2 || digest(c.artifact.decision)!==c.artifact.sha256)) throw Error('INVALID_TCM_REVIEW_SOURCE');
  const get=async(path,payload)=>{
    const res=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(120000),
      ...(payload?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)}:{})});
    if(!res.ok) throw Error('LOCAL_JUDGE_REQUEST_FAILED');
    return res.json();
  };
  const entry=(await get('/api/tags')).models.find(m=>m.name===model);
  if(!entry || !/^[a-f0-9]{64}$/.test(entry.digest) || !/^[\w.-]+:[\w.-]+$/.test(model) || /cloud/.test(model))
    throw Error('LOCAL_JUDGE_NOT_INSTALLED');
  const rubric=JSON.parse(readFileSync(new URL('./rubric.json',import.meta.url)));
  const result={runId:report.runId,sourceRunSha256:digest(bytes),status:'running',admission:'diagnostic_only',
    model:'ollama/'+model.replace(':','-'),startedAt:new Date().toISOString(),instructionSha256:digest(reviewPolicy),
    rubric,rubricSha256:digest(rubric),temperature:0,reasoningEffort:'off',maxOutputTokens:1024,
    calibration:null,human_annotation:null,releaseDecision:'not-evaluated',items:[]};
  const out=join(dirname(file),'independent-diagnostic.json');
  const save=(flag='w')=>writeFileSync(out,JSON.stringify(result,null,2)+'\n',{mode:0o600,flag});
  save('wx');
  try{
    for(const c of report.cases){
      const candidate=JSON.stringify(c.artifact.decision,null,2);
      const {prompt,schema}=reviewRequest(rubric,c.input,candidate);
      const startedAt=new Date().toISOString();
      if(!schema){
        result.items.push({id:c.id,startedAt,completedAt:new Date().toISOString(),inputSha256:digest(prompt),candidateSha256:digest(candidate),
          instructionSha256:result.instructionSha256,status:'invalid-judge-output',error:'DIAGNOSTIC_EVIDENCE_INVALID',human_annotation:null});
        save();continue;
      }
      const completion=await get('/api/chat',{model,stream:false,think:false,format:schema,options:{temperature:0,num_ctx:4096,num_predict:1024},
        messages:[{role:'system',content:reviewPolicy},{role:'user',content:prompt}]});
      let judgment=null,error=null;
      try{
        if(completion.model!==model || !completion.done || completion.done_reason!=='stop' || !completion.message?.content)
          throw Error('DIAGNOSTIC_PROVIDER_INCOMPLETE');
        judgment=validateDiagnostic(resolveReview(JSON.parse(completion.message.content),candidate,rubric),candidate,rubric);
      }catch(e){error=e.message.startsWith('DIAGNOSTIC_')?e.message:'DIAGNOSTIC_JSON_INVALID';}
      const item={id:c.id,startedAt,completedAt:new Date().toISOString(),inputSha256:digest(prompt),candidateSha256:digest(candidate),
        instructionSha256:result.instructionSha256,judgment,error,human_annotation:null,
        status:error?'invalid-judge-output':'diagnostic_only',providerStatus:completion.done?'completed':'incomplete',
        receipt:{model:result.model,apiId:'local-'+randomUUID(),providerRevision:entry.digest,
          source:'local-ollama',status:error?'invalid':'passed',inputTokens:completion.prompt_eval_count,outputTokens:completion.eval_count}};
      result.items.push(item);
      save();
    }
    if((await get('/api/tags')).models.find(m=>m.name===model)?.digest!==entry.digest) throw Error('LOCAL_JUDGE_MODEL_CHANGED');
    result.status='completed';
    return result;
  }catch(e){result.status='interrupted';throw e;}
  finally{result.completedAt=new Date().toISOString();save();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=await independentReview(resolve(process.argv[2]),process.env.OLLAMA_HOST||'http://127.0.0.1:11434',process.argv[3]);
  console.log(result.model,result.items.length,result.status);
}
