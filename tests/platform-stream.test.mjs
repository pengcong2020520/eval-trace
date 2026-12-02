import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID,createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp,rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createServices } from '../app/data/services.mjs';
import { RuntimeCapacity } from '../app/rollout/shadow.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(operation,predicate,label='condition',timeoutMs=5000){const started=performance.now();let value;while(performance.now()-started<timeoutMs){value=await operation();if(predicate(value))return value;await delay(5);}assert.fail(`${label} timed out: ${JSON.stringify(value)}`);}
function gatedProvider({crashPartial=null}={}){
 const calls=[];
 return {mode:'replay',evidenceMode:'protocol-fixture',calls,
  async generate(input){let resolve,reject;const pending=new Promise((yes,no)=>{resolve=yes;reject=no;});const turnId=randomUUID();const control={input,turnId,emit(text,overrides={}){return input.onDelta({ownerId:input.ownerId,threadId:input.threadId,taskId:input.taskId,nativeThreadId:`fixture-${input.threadId}`,turnId,itemId:'fixture-item',text,...overrides});},finish(text='# Durable fixture\nComplete.\n'){resolve({text,tools:[{name:'skill_read',skillName:'spec-writer',status:'completed'}],usage:{inputTokens:20,outputTokens:10,estimatedCost:0.001,currency:'CNY',source:'handwritten-provider-delta-fixture'}});},reject};calls.push(control);if(crashPartial)control.emit(crashPartial);return pending;},
  async close(){for(const control of calls)control.reject(Object.assign(new Error('Protocol fixture stopped'),{code:'FIXTURE_STOPPED',uncertain:true}));},
 };
}
async function setup(t,{dataDir,provider=gatedProvider(),services,cleanupDirectory=false}={}){
 const directory=dataDir || await mkdtemp(path.join(os.tmpdir(),'platform-stream-'));const app=createApplication({dataDir:directory,provider,services});await app.listen();
 t.after(async()=>{await app.close();if(!dataDir || cleanupDirectory)await rm(directory,{recursive:true,force:true});});
 const request=async(route,{token,method='GET',body}={})=>{const response=await fetch(app.baseUrl+route,{method,headers:{...(token?{authorization:`Bearer ${token}`} :{}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,data:await response.json()};};
 const login=async(username)=>(await request('/auth/login',{method:'POST',body:{username,password:'local-demo'}})).data;
 const session=async(token)=>(await request('/sessions',{token,method:'POST',body:{}})).data.id;
 const submit=(token,threadId,id='stream-task')=>request('/messages',{token,method:'POST',body:{threadId,clientMessageId:id,text:'Write a short outline.'}});
 const job=(token,threadId,id='stream-task')=>request(`/state?threadId=${threadId}`,{token}).then(result=>result.data.queue.jobs.find(item=>item.id===id));
 const call=(id='stream-task',index=0)=>until(async()=>provider.calls.filter(control=>control.input.taskId===id)[index],Boolean,'provider dispatch');
 return {app,dataDir:directory,provider,request,login,session,submit,job,call};
}
async function stream(app,token,threadId,lastEventId){
 const controller=new AbortController();const response=await fetch(`${app.baseUrl}/events?threadId=${threadId}`,{headers:{authorization:`Bearer ${token}`,...(lastEventId===undefined?{}:{'last-event-id':String(lastEventId)})},signal:controller.signal});assert.equal(response.status,200);
 const reader=response.body.getReader(),decoder=new TextDecoder(),events=[];let failure;
 const reading=(async()=>{let buffer='';try{while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let boundary;while((boundary=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);const lines=frame.split('\n'),data=lines.filter(line=>line.startsWith('data: ')).map(line=>line.slice(6)).join('\n');if(!data)continue;events.push({id:Number(lines.find(line=>line.startsWith('id: '))?.slice(4)),type:lines.find(line=>line.startsWith('event: '))?.slice(7),data:JSON.parse(data)});}}}catch(error){if(!controller.signal.aborted)failure=error;}})();
 return {events,next:predicate=>until(async()=>{if(failure)throw failure;return events.find(predicate);},Boolean,'SSE event'),async close(){controller.abort();await reader.cancel().catch(()=>{});await reading;}};
}
function rows(directory,sql,...args){const db=new DatabaseSync(path.join(directory,'eval-trace.sqlite'));try{return db.prepare(sql).all(...args);}finally{db.close();}}

if(process.argv.includes('--stream-server-fixture')){
 const provider=gatedProvider({crashPartial:'# Crash fixture\nPersisted before kill.\n'}),app=createApplication({dataDir:process.argv[3],provider});await app.listen();process.send?.({baseUrl:app.baseUrl});
}else{
 test('real HTTP persists partial text and replays numbered deltas only for their owner',{timeout:20000},async t=>{
  const s=await setup(t),alice=await s.login('alice'),bob=await s.login('bob'),threadId=await s.session(alice.token);assert.equal((await s.submit(alice.token,threadId)).status,202);const control=await s.call();
  const first=await stream(s.app,alice.token,threadId);t.after(()=>first.close());const initial=await first.next(event=>event.type==='state');assert.ok(initial.id>0);
  await control.emit('# Durable\n');const one=await first.next(event=>event.type==='delta');assert.ok(Number.isSafeInteger(one.id)&&one.id>initial.id);assert.equal(one.data.turnId,control.turnId);
  await control.emit('FOREIGN_OWNER',{ownerId:bob.user.id});await control.emit('FOREIGN_THREAD',{threadId:randomUUID()});await control.emit('FOREIGN_TASK',{taskId:'other-task'});
  const live=await s.job(alice.token,threadId);assert.equal(live.status,'running');assert.equal(live.partialReply,'# Durable\n');assert.equal(live.partialTurnId,control.turnId);assert.deepEqual(live.artifacts || [],[]);
  await first.close();await control.emit('After reconnect.\n');
  const replay=await stream(s.app,alice.token,threadId,one.id);t.after(()=>replay.close());const two=await replay.next(event=>event.type==='delta');assert.ok(two.id>one.id);assert.equal(two.data.text,'After reconnect.\n');assert.equal(replay.events.some(event=>event.id===one.id),false);
  assert.equal((await s.request(`/events?threadId=${threadId}`,{token:bob.token})).status,404);assert.equal((await s.request(`/state?threadId=${threadId}`,{token:bob.token})).status,404);
  const saved=rows(s.dataDir,"SELECT id,state_json FROM events WHERE session_id=? AND event_type='delta' ORDER BY id",threadId);assert.deepEqual(saved.map(row=>row.id),[one.id,two.id]);assert.equal(saved.map(row=>JSON.parse(row.state_json).text).join(''),'# Durable\nAfter reconnect.\n');
  control.finish('# Durable\nAfter reconnect.\n');const waiting=await until(()=>s.job(alice.token,threadId),job=>job.status==='waiting','outline waiting');assert.equal(waiting.checks.every(check=>check.passed),true);
  assert.equal((await s.request('/tasks/confirm',{token:alice.token,method:'POST',body:{threadId,taskId:'stream-task'}})).status,202);const final=await s.call('stream-task',1);assert.equal((await s.job(alice.token,threadId)).partialReply,'');await final.emit('# Final\n');assert.equal((await s.job(alice.token,threadId)).partialTurnId,final.turnId);assert.notEqual(final.turnId,control.turnId);final.finish('# Final\nAccepted.\n');const completed=await until(()=>s.job(alice.token,threadId),job=>job.status==='completed','final completion');assert.equal(completed.artifacts.length,1);
 });

 test('cancellation keeps partial evidence and rejects late deltas and successful artifacts',{timeout:15000},async t=>{
  const s=await setup(t),alice=await s.login('alice'),threadId=await s.session(alice.token);await s.submit(alice.token,threadId);const control=await s.call();await control.emit('# Partial\nNot completed.\n');
  assert.equal((await s.request('/tasks/cancel',{token:alice.token,method:'POST',body:{threadId,taskId:'stream-task'}})).status,202);assert.equal(control.input.signal.aborted,true);
  await control.emit('LATE_SUFFIX');control.finish('# Fake late success\n');const cancelled=await until(()=>s.job(alice.token,threadId),job=>job.status==='cancelled','cancelled state');
  await until(async()=>(await s.request('/workbench',{token:alice.token})).data.runtime.activeOwners,count=>count===0,'cancelled execution settled');
  assert.equal(cancelled.partialReply,'# Partial\nNot completed.\n');assert.equal(cancelled.partialTurnId,control.turnId);assert.deepEqual(cancelled.artifacts || [],[]);assert.equal((await s.request('/workspace?path=outputs',{token:alice.token})).data.entries.length,0);assert.equal((await s.request('/workspace?path=drafts',{token:alice.token})).data.entries.length,0);
  assert.equal(rows(s.dataDir,"SELECT * FROM turns WHERE task_id='stream-task'").length,0);assert.equal(rows(s.dataDir,"SELECT * FROM events WHERE event_type='delta'").length,1);
 });

 test('a killed HTTP server restores durable partial text as unconfirmed and waits for explicit retry',{timeout:20000},async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'platform-stream-crash-'));let child,childExited=false;const apps=[];t.after(async()=>{if(child&&!childExited){child.kill('SIGKILL');await new Promise(resolve=>child.once('exit',resolve));}for(const app of apps)await app.close();await rm(dataDir,{recursive:true,force:true});});
  child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--stream-server-fixture',dataDir],{stdio:['ignore','ignore','pipe','ipc']});let errors='';child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-4000);});const exited=new Promise(resolve=>child.once('exit',()=>{childExited=true;resolve();}));
  const info=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error(`Fixture child did not start: ${errors}`)),5000);child.once('message',message=>{clearTimeout(timer);resolve(message);});child.once('error',error=>{clearTimeout(timer);reject(error);});});
  const request=async(route,body,token)=>{const response=await fetch(info.baseUrl+route,{method:body?'POST':'GET',headers:{...(token?{authorization:`Bearer ${token}`} :{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return {status:response.status,data:await response.json()};};
  const token=(await request('/auth/login',{username:'alice',password:'local-demo'})).data.token,threadId=(await request('/sessions',{},token)).data.id;await request('/messages',{threadId,clientMessageId:'crashed-task',text:'Crash recovery fixture'},token);
  const before=await until(async()=>(await request(`/state?threadId=${threadId}`,null,token)).data.queue.jobs[0],job=>job?.partialReply.includes('Persisted before kill'),'durable pre-crash partial');assert.equal(before.status,'running');assert.ok(before.partialTurnId);
  child.kill('SIGKILL');await exited;const provider=gatedProvider(),app=createApplication({dataDir,provider});apps.push(app);await app.listen();
  const restoredRequest=async(route,body)=>{const response=await fetch(app.baseUrl+route,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return {status:response.status,data:await response.json()};};
  const restored=(await restoredRequest(`/state?threadId=${threadId}`)).data.queue.jobs[0];assert.equal(restored.status,'unconfirmed');assert.equal(restored.error.code,'RUNTIME_RESTARTED');assert.equal(restored.partialReply,before.partialReply);assert.equal(restored.partialTurnId,before.partialTurnId);assert.equal(provider.calls.length,0);assert.deepEqual(restored.artifacts || [],[]);
  assert.equal((await restoredRequest('/tasks/retry',{threadId,taskId:'crashed-task'})).status,202);const retry=await until(async()=>provider.calls[0],Boolean,'explicit retry dispatch');assert.equal((await restoredRequest(`/state?threadId=${threadId}`)).data.queue.jobs[0].partialReply,'');await retry.emit('# Retry partial\n');assert.notEqual(retry.turnId,before.partialTurnId);assert.equal((await restoredRequest(`/state?threadId=${threadId}`)).data.queue.jobs[0].partialTurnId,retry.turnId);retry.finish('# Retry complete\n');await until(async()=>(await restoredRequest(`/state?threadId=${threadId}`)).data.queue.jobs[0],job=>job.status==='waiting','retry completion');
 });

 test('primary capacity is reserved while the task remains queued and serializes HTTP dispatch',{timeout:15000},async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'platform-stream-capacity-'));const capacity=new RuntimeCapacity(1),services=createServices({dataDir,capacity}),s=await setup(t,{dataDir,services,cleanupDirectory:true}),alice=await s.login('alice'),bob=await s.login('bob'),aliceThread=await s.session(alice.token),bobThread=await s.session(bob.token);
  const realReserve=capacity.reserve.bind(capacity),observed=[];capacity.reserve=(owner,options)=>{if([alice.user.id,bob.user.id].includes(owner))observed.push(rows(dataDir,'SELECT status FROM tasks WHERE owner_id=? ORDER BY created_ms',owner).map(row=>row.status));return realReserve(owner,options);};const release=capacity.reserve('occupied-owner');
  await s.submit(alice.token,aliceThread,'alice-capacity');const queued=await until(()=>s.job(alice.token,aliceThread,'alice-capacity'),job=>job.status==='queued','capacity-blocked queue');assert.equal(queued.error,null);assert.equal(s.provider.calls.length,0);assert.equal(capacity.primaryQueueDepth,1);
  release();await s.submit(bob.token,bobThread,'bob-capacity');const first=await s.call('alice-capacity');assert.equal((await s.job(bob.token,bobThread,'bob-capacity')).status,'queued');assert.ok(observed.every(states=>states.every(status=>status==='queued')));first.finish();await until(()=>s.job(alice.token,aliceThread,'alice-capacity'),job=>job.status==='waiting','first completed');const second=await s.call('bob-capacity');second.finish();await until(()=>s.job(bob.token,bobThread,'bob-capacity'),job=>job.status==='waiting','second completed');assert.equal(capacity.active.size,0);assert.equal(s.provider.calls.length,2);
 });

 test('canonical journal task hashes keep email and phone IDs causal without poisoning other owners',{timeout:15000},async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'platform-stream-journal-'));const services=createServices({dataDir}),s=await setup(t,{dataDir,services,cleanupDirectory:true}),alice=await s.login('alice'),bob=await s.login('bob'),aliceThread=await s.session(alice.token),bobThread=await s.session(bob.token);
  assert.equal((await s.submit(alice.token,aliceThread,'task 汉字')).status,400);
  const IDs=['alice@example.com','13800138000'];for(const id of IDs){assert.equal((await s.submit(alice.token,aliceThread,id)).status,202);const call=await s.call(id);call.finish();await until(()=>s.job(alice.token,aliceThread,id),job=>job.status==='waiting','canonical task completion');assert.equal((await s.request('/tasks/feedback',{token:alice.token,method:'POST',body:{threadId:aliceThread,taskId:id,rating:'up'}})).status,200);}
  await s.submit(bob.token,bobThread,IDs[0]);const bobCall=await until(async()=>s.provider.calls.find(call=>call.input.ownerId===bob.user.id),Boolean,'other owner dispatch');bobCall.finish();await until(()=>s.job(bob.token,bobThread,IDs[0]),job=>job.status==='waiting','other owner completion');
  await until(async()=>rows(dataDir,"SELECT method,code FROM platform_journal WHERE status='queued'"),items=>items.length===0,'journal delivery');
  const canonical=(owner,id)=>createHash('sha256').update(JSON.stringify([owner,id])).digest('hex'),ledger=services.store.rows('SELECT data FROM tasks');assert.equal(ledger.length,3);assert.ok(ledger.some(task=>task.ownerId===alice.user.id&&task.taskId===canonical(alice.user.id,IDs[0])));assert.ok(ledger.some(task=>task.ownerId===bob.user.id&&task.taskId===canonical(bob.user.id,IDs[0])));assert.notEqual(canonical(alice.user.id,IDs[0]),canonical(bob.user.id,IDs[0]));
  for(const method of ['recordTask','recordTurn','recordUsage','recordEvent']){const facts=rows(dataDir,'SELECT payload FROM platform_journal WHERE method=?',method).map(row=>JSON.parse(row.payload));assert.ok(facts.length);assert.ok(facts.every(fact=>/^[a-f0-9]{64}$/.test(fact.taskId)));}
  assert.equal(services.store.rows('SELECT data FROM turns').length,3);assert.equal(services.store.rows('SELECT data FROM usage').length,3);
 });
}
