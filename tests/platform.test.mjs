import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { boundedEditDistance,createArtifactCapabilities } from '../app/server/artifact-capabilities.mjs';
async function setup(t){const dataDir=await mkdtemp(path.join(os.tmpdir(),'platform-'));const provider=createReplayProvider();const app=createApplication({dataDir,provider});await app.listen();t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const req=async(endpoint,{token,method='GET',body}={})=>{const response=await fetch(app.baseUrl+endpoint,{method,headers:{...(token?{authorization:`Bearer ${token}`} :{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return {status:response.status,data:await response.json()};};
 const login=async(username)=>(await req('/auth/login',{method:'POST',body:{username,password:'local-demo'}})).data.token;
 return {app,dataDir,provider,req,login};}
async function finalTask(s,token,threadId,id){await s.req('/messages',{token,method:'POST',body:{threadId,clientMessageId:id,text:s.provider.scenario.prompt}});for(const wanted of ['waiting','completed']){if(wanted==='completed')await s.req('/tasks/confirm',{token,method:'POST',body:{threadId,taskId:id}});let job;const end=Date.now()+5000;do{job=(await s.req(`/state?threadId=${threadId}`,{token})).data.queue.jobs.find(x=>x.id===id);if(job.status===wanted)break;await new Promise(r=>setTimeout(r,10));}while(Date.now()<end);if(job.status!==wanted){const db=new DatabaseSync(path.join(s.dataDir,'eval-trace.sqlite'));const errors=db.prepare("SELECT method,code FROM platform_journal WHERE status='queued'").all();db.close();assert.fail(JSON.stringify({error:job.error,journal:errors}));}if(wanted==='completed')return job;}}
test('platform binds previews/adoption to bytes and owner and persists task-level feedback',async t=>{const s=await setup(t),token=await s.login('alice'),bob=await s.login('bob'),admin=await s.login('admin');const threadId=(await s.req('/sessions',{token,method:'POST',body:{}})).data.id;
 const first=await finalTask(s,token,threadId,'first'),second=await finalTask(s,token,threadId,'second');
 for(const task of [first,second])assert.equal((await s.req('/tasks/feedback',{token,method:'POST',body:{threadId,taskId:task.id,rating:'down',text:'check'}})).status,200);
 assert.equal((await s.req('/admin/queue',{token:admin})).data.items.length,2);
 const artifact=second.artifacts[0],preview=await s.req('/previews',{token,method:'POST',body:{path:artifact.path}});assert.equal(preview.status,201);
 const fetched=await fetch(s.app.baseUrl+preview.data.url);assert.equal(fetched.status,200);assert.match(fetched.headers.get('content-security-policy'),/sandbox/);
 assert.equal((await s.req('/tasks/adopt',{token:bob,method:'POST',body:{threadId,taskId:second.id,...artifact}})).status,404);
 assert.equal((await s.req('/tasks/adopt',{token,method:'POST',body:{threadId,taskId:second.id,path:artifact.path,sha256:'0'.repeat(64)}})).status,409);
 const adopted=await s.req('/tasks/adopt',{token,method:'POST',body:{threadId,taskId:second.id,...artifact}});assert.equal(adopted.data.editDistance,0);
 const traces=(await s.req(`/traces?threadId=${threadId}`,{token})).data.traces;assert.equal(traces.length,4);assert.equal(traces[0].source,'protocol-fixture');assert.equal((await s.req(`/traces?threadId=${threadId}`,{token:bob})).status,404);
 assert.equal((await s.req('/admin/ab-metrics',{token:admin})).data.canPromote,false);assert.equal((await s.req('/admin/audit',{token:admin})).data.items.filter(row=>row.action==='artifact_adopted').length,1);
 const changedPath=path.join(s.dataDir,'workspaces',(await s.req('/auth/me',{token})).data.user.id,artifact.path);await rm(changedPath);await writeFile(changedPath,'changed');assert.equal((await fetch(s.app.baseUrl+preview.data.url)).status,410);
});
test('proposals require current-owner confirmation and only allowed workflows',async t=>{const s=await setup(t),token=await s.login('alice');const threadId=(await s.req('/sessions',{token,method:'POST',body:{}})).data.id;await finalTask(s,token,threadId,'source');
 const propose=workflow=>s.req('/tasks/propose',{token,method:'POST',body:{threadId,sourceTaskId:'source',workflow,params:{text:s.provider.scenario.prompt},reason:'Prepare a follow-up document'}});
 assert.equal((await propose('shell')).status,403);const allowed=await propose('write-spec');assert.equal(allowed.data.status,'proposed');assert.equal((await s.req(`/state?threadId=${threadId}`,{token})).data.queue.jobs.at(-1).status,'proposed');
 assert.equal((await s.req('/tasks/confirm',{token,method:'POST',body:{threadId,taskId:allowed.data.taskId}})).status,202);
});
test('edit distance bounds work and preview expiry never reports a valid artifact',async()=>{assert.equal(boundedEditDistance('cat','cut').value,1/3);assert.equal(boundedEditDistance('x'.repeat(3000),'y'.repeat(3000)).value,null);let now=1;const caps=createArtifactCapabilities({readFile:async()=>({content:'abc',sha256:'a'.repeat(64)}),now:()=>now,ttlMs:1});const issued=await caps.issue('owner','outputs/a.md');now=3;await assert.rejects(caps.read(issued.url.split('/').at(-1)),{code:'PREVIEW_EXPIRED'});});

test('unusual IDs fail early or remain canonical without poisoning another owner journal',async t=>{const s=await setup(t),alice=await s.login('alice'),bob=await s.login('bob');const a=(await s.req('/sessions',{token:alice,method:'POST',body:{}})).data.id,b=(await s.req('/sessions',{token:bob,method:'POST',body:{}})).data.id;assert.equal((await s.req('/messages',{token:alice,method:'POST',body:{threadId:a,clientMessageId:'task 汉字',text:s.provider.scenario.prompt}})).status,400);await finalTask(s,alice,a,'alice@example.com');await finalTask(s,alice,a,'13812345678');await finalTask(s,bob,b,'unaffected');const admin=await s.login('admin');let pending;const deadline=Date.now()+3000;do{pending=(await s.req('/admin/flywheel',{token:admin})).data.factDeliveryPending;if(pending===0)break;await new Promise(r=>setTimeout(r,20));}while(Date.now()<deadline);assert.equal(pending,0);});
