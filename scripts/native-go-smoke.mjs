import { performance } from 'node:perf_hooks';
import { randomUUID,createHash } from 'node:crypto';
import { mkdir,writeFile } from 'node:fs/promises';
const baseUrl=process.env.LIVE_APP_URL || 'http://127.0.0.1:4317';
const request=async(route,{token,method='GET',body,raw,status=200}={})=>{
 const response=await fetch(baseUrl+route,{method,headers:{...(token?{authorization:`Bearer ${token}`} :{}),...(body?{'content-type':'application/json'}:{})},body:raw ?? (body?JSON.stringify(body):undefined),signal:AbortSignal.timeout(15000)});
 const data=await response.json();if(response.status!==status)throw Object.assign(new Error(`LIVE_HTTP_${response.status}`),{code:data.code || `LIVE_HTTP_${response.status}`});return data;};
const receipt={source:'actual-local-native-go-workflow',model:'deepseek-v4.1-flash',steps:[],status:'running',capturedAt:new Date().toISOString()};
async function waitReady(){const deadline=performance.now()+30000;while(performance.now()<deadline){try{const r=await fetch(baseUrl+'/health',{signal:AbortSignal.timeout(2000)});if(r.ok && (await r.json()).mode==='native')return;}catch{}await new Promise(r=>setTimeout(r,200));}throw new Error('NATIVE_READINESS_TIMEOUT');}
try{
 await waitReady();const health=await request('/health');if(health.mode!=='native' || health.evidenceMode!=='live-model')throw new Error('LIVE_MODE_REQUIRED');
 const {token}=await request('/auth/login',{method:'POST',body:{username:'admin',password:process.env.APP_ADMIN_PASSWORD}});
 const {id:threadId}=await request('/sessions',{token,method:'POST',body:{name:`Native Go acceptance ${randomUUID().slice(0,8)}`},status:201});
 const taskId=`live-${randomUUID()}`;
 await request('/messages',{token,method:'POST',body:{threadId,clientMessageId:taskId,text:'先读取 spec-writer 技能，再输出一个简短的 Markdown 方案（以 # 开头）。主题：知识库导入，上限500个文件，SHA-256去重，Word二期，保留策略待确认。不要调用shell。'},status:202});
 for(const expected of ['waiting','completed']){
  if(expected==='completed')await request('/tasks/confirm',{token,method:'POST',body:{threadId,taskId},status:202});
  const deadline=Date.now()+120000;let job;
  while(Date.now()<deadline){job=(await request(`/state?threadId=${threadId}`,{token})).queue.jobs.find(row=>row.id===taskId);if(job.status===expected)break;if(['failed','unconfirmed','cancelled'].includes(job.status))throw Object.assign(new Error('LIVE_TASK_FAILED'),{code:job.error?.code || 'LIVE_TASK_FAILED'});await new Promise(r=>setTimeout(r,500));}
  if(job.status!==expected)throw new Error('LIVE_WORKFLOW_TIMEOUT');
  if(job.selectedModel!==receipt.model)throw new Error('LIVE_MODEL_MISMATCH');
  if(!job.tools.some(tool=>tool.name==='skill_read' && tool.skillName==='spec-writer' && tool.status==='completed'))throw new Error('LIVE_SKILL_MISSING');
  receipt.steps.push({status:job.status,traceId:job.traceId,model:job.selectedModel,agentHash:job.agentHash,inputTokens:job.usage.inputTokens,outputTokens:job.usage.outputTokens,cashCostUsd:job.usage.billedCashCostUsd,listCostUsd:job.usage.listCostUsd,reportedAllowance:job.usage.reportedAllowance,allowanceUnit:job.usage.allowanceUnit,nativeThreadId:job.nativeThreadId});
  if(expected==='completed'){const artifact=job.artifacts[0],file=await request(`/workspace/read?path=${encodeURIComponent(artifact.path)}`,{token});if(createHash('sha256').update(file.content).digest('hex')!==artifact.sha256)throw new Error('LIVE_ARTIFACT_HASH_MISMATCH');receipt.artifactSha256=artifact.sha256;}
 }
 receipt.status='passed';console.log('LIVE NATIVE GO PASS: skill -> review -> confirmation -> hashed final artifact');
}catch(error){receipt.status='failed';receipt.code=/^[A-Z0-9_]{1,80}$/.test(error.code || error.message)?error.code || error.message:'LIVE_ACCEPTANCE_FAILED';console.error(receipt.code);process.exitCode=1;}
finally{await mkdir('artifacts',{recursive:true});await writeFile('artifacts/native-go-smoke.json',JSON.stringify(receipt,null,2));}
