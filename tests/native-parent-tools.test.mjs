import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp,rm,readdir,lstat,chown } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { nativeToolSpecs,createParentToolHandler } from '../app/server/native-tools.mjs';
import { createNativeProvider } from '../app/runtime/native-provider.mjs';
import { createObservability } from '../app/observability/bridge.mjs';

// Handwritten Responses gateway; the Codex process, application handlers and HTTP are real.
const flatten=body=>(body.tools || []).flatMap(tool=>tool.type==='namespace'?tool.tools.map(item=>({...item,namespace:tool.name})):[tool]);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(operation,predicate,label,timeoutMs=10000){const started=performance.now();let value;while(performance.now()-started<timeoutMs){value=await operation();if(predicate(value))return value;await delay(5);}assert.fail(`${label}: ${JSON.stringify(value)}`);}
async function gatewayFixture(sequence){
 const requests=[],errors=[],spans=[];let release;const gate=new Promise(resolve=>release=resolve),state={awaiting:0,document:null};
 const server=createServer(async(req,res)=>{try{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());
  if(req.url==='/v1/traces'){for(const resource of body.resourceSpans || [])for(const scope of resource.scopeSpans || [])for(const span of scope.spans || [])spans.push(span);res.writeHead(200,{'content-type':'application/json'});res.end('{}');return;}
  requests.push(body);
  const input=body.input || [];let user=-1;for(let i=0;i<input.length;i++)if(input[i].role==='user')user=i;const count=input.slice(user+1).filter(item=>item.type==='function_call_output').length;
  let item;if(count<sequence.length){const name=sequence[count],spec=flatten(body).find(tool=>tool.name===name);if(!spec)throw new Error(`Exact registered tool absent: ${name}`);
   const argumentsByName={skill_read:{skillName:'spec-writer'},list_files:{path:'inputs/uploads'},kb_search:{query:'specification'},kb_read:{id:'demo-spec-writing-guide'},kb_submit_revision:{id:'demo-spec-writing-guide',expectedSha256:state.document?.sha256,expectedRevision:state.document?.revision,content:'# Pending native tool fixture revision\nRequires a human approval.',reason:'Protocol fixture proposes a revision.'},propose_task:{workflow:'write-spec',params:{text:'Pending follow-up from a native tool fixture.'},reason:'User confirmation is required.'}};
   item={type:'function_call',id:randomUUID(),call_id:randomUUID(),name,...(spec.namespace?{namespace:spec.namespace}:{}),arguments:JSON.stringify(argumentsByName[name]),status:'completed'};
  }else{state.awaiting++;await gate;item={type:'message',id:randomUUID(),role:'assistant',status:'completed',content:[{type:'output_text',text:'# Native parent-tool fixture\nSource: handwritten model protocol fixture.\n',annotations:[]}]};}
  res.writeHead(200,{'content-type':'text/event-stream'});const event=(type,data)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`),id=randomUUID();
  event('response.created',{response:{id,object:'response',status:'in_progress',output:[]}});event('response.output_item.added',{output_index:0,item:item.type==='function_call'?{...item,arguments:'',status:'in_progress'}:{...item,content:[],status:'in_progress'}});
  if(item.type==='function_call'){event('response.function_call_arguments.delta',{item_id:item.id,output_index:0,delta:item.arguments});event('response.function_call_arguments.done',{item_id:item.id,output_index:0,arguments:item.arguments});}
  else{const fields={item_id:item.id,output_index:0,content_index:0};event('response.content_part.added',{...fields,part:{type:'output_text',text:'',annotations:[]}});event('response.output_text.delta',{...fields,delta:item.content[0].text});event('response.output_text.done',{...fields,text:item.content[0].text});event('response.content_part.done',{...fields,part:item.content[0]});}
  event('response.output_item.done',{output_index:0,item});event('response.completed',{response:{id,object:'response',status:'completed',model:body.model,output:[item],usage:{input_tokens:100,output_tokens:20,total_tokens:120}}});res.end();
 }catch(error){errors.push(error.message);if(!res.headersSent)res.writeHead(500);res.end('handwritten gateway fixture failed');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return {requests,errors,spans,state,release,url:`http://127.0.0.1:${server.address().port}/v1`,async close(){release();await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}};
}
async function setup(t,sequence){
 const dataDir=await mkdtemp(path.join(os.tmpdir(),'native-parent-tools-')),gateway=await gatewayFixture(sequence),calls=[];let app;
 const parent=createParentToolHandler(()=>app);
 const config={dataDir,upstreamBaseUrl:gateway.url,gatewayApiKey:'parent-tools-handwritten-fixture-key',model:'native-parent-tools-fixture',requireIsolation:process.platform==='linux'&&process.getuid()===0,usageSource:'native-protocol-fixture',pricing:{inputPerMillion:3,cachedInputPerMillion:0.3,outputPerMillion:12,currency:'CNY'},timeoutMs:15000};
 const observability=createObservability({endpoint:gateway.url+'/traces',secrets:[config.gatewayApiKey],flushIntervalMs:0});
 const provider=createNativeProvider({...config,observability,extraTools:nativeToolSpecs,onToolCall:async(call,context)=>{const received={call,context};calls.push(received);received.result=await parent(call,context);return received.result;}});
 app=createApplication({dataDir,provider,allowDemoAccounts:true});await app.listen();
 t.after(async()=>{gateway.release();await app.close();await gateway.close();if(process.platform==='linux'&&process.getuid()===0){for(const name of await readdir(path.join(dataDir,'native'))){const home=path.join(dataDir,'native',name,'codex'),stat=await lstat(home).catch(()=>null);if(!stat?.isDirectory())continue;await promisify(execFile)(process.execPath,['-e','const fs=require("node:fs"),p=require("node:path");for(const name of fs.readdirSync(process.argv[1]))fs.rmSync(p.join(process.argv[1],name),{recursive:true,force:true})',home],{uid:stat.uid,gid:stat.uid,env:{}});await chown(home,0,0);}}await rm(dataDir,{recursive:true,force:true});});
 const request=async(route,{token,method='GET',body,raw}={})=>{const response=await fetch(app.baseUrl+route,{method,headers:{...(token?{authorization:`Bearer ${token}`} :{}),...(body?{'content-type':'application/json'}:{})},body:raw??(body?JSON.stringify(body):undefined)});return {status:response.status,data:await response.json()};};
 const login=async username=>(await request('/auth/login',{method:'POST',body:{username,password:'local-demo'}})).data;
 const session=async token=>(await request('/sessions',{token,method:'POST',body:{}})).data.id;
 const submit=(token,threadId,taskId,marker)=>request('/messages',{token,method:'POST',body:{threadId,clientMessageId:taskId,text:`Write an outline. OWNER_MARKER_${marker}`}});
 const state=(token,threadId)=>request(`/state?threadId=${threadId}`,{token}).then(result=>result.data);
 return {dataDir,gateway,calls,provider,app,config,parent,request,login,session,submit,state};
}

test('exact application native specs initialize pinned Codex and invoke all real parent handlers',{timeout:60000},async t=>{
 assert.ok(nativeToolSpecs.every(spec=>spec.type==='function'));
 const names=nativeToolSpecs.map(spec=>spec.name),s=await setup(t,['skill_read',...names]),alice=await s.login('alice'),bob=await s.login('bob'),threadId=await s.session(alice.token),bobThread=await s.session(bob.token);
 assert.equal((await s.request('/workspace/files?path=inputs/uploads/alice-marker.md',{token:alice.token,method:'PUT',raw:'Alice-only fixture input'})).status,201);assert.equal((await s.request('/workspace/files?path=inputs/uploads/bob-marker.md',{token:bob.token,method:'PUT',raw:'Bob-only fixture input'})).status,201);
 const before=(await s.request('/knowledgebase/demo-spec-writing-guide',{token:alice.token})).data.document;s.gateway.state.document=before;
 assert.equal((await s.submit(alice.token,threadId,'native-parent-task','alice')).status,202);await until(async()=>s.gateway.state.awaiting,count=>count===1,'actual native parent tool sequence');
 assert.deepEqual(s.gateway.errors,[]);assert.deepEqual(s.calls.map(item=>item.call.tool),names);assert.ok(s.calls.every(item=>item.result?.success===true));
 for(const spec of nativeToolSpecs)assert.ok(flatten(s.gateway.requests[0]).some(item=>item.name===spec.name&&item.type==='function'));
 const listing=s.calls.find(item=>item.call.tool==='list_files'),entries=JSON.parse(listing.result.contentItems[0].text).entries;assert.ok(entries.some(item=>item.name==='alice-marker.md'));assert.equal(entries.some(item=>item.name==='bob-marker.md'),false);
 const context=listing.context;assert.equal(context.ownerId,alice.user.id);assert.equal(context.threadId,threadId);assert.equal(context.taskId,'native-parent-task');assert.notEqual(context.nativeThreadId,threadId);assert.ok(context.nativeThreadId&&context.turnId);assert.equal(Object.isFrozen(context),true);
 assert.ok(s.calls.every(item=>item.context.ownerId===alice.user.id&&item.context.threadId===threadId&&item.context.taskId==='native-parent-task'&&item.context.nativeThreadId===context.nativeThreadId&&item.context.turnId===context.turnId));
 await assert.rejects(s.app.handleTool({...context,ownerId:bob.user.id},'list_files',{path:'inputs/uploads'}),{code:'SESSION_NOT_FOUND'});await assert.rejects(s.app.handleTool({...context,threadId:bobThread},'list_files',{path:'inputs/uploads'}),{code:'SESSION_NOT_FOUND'});await assert.rejects(s.app.handleTool({...context,threadId:context.nativeThreadId},'list_files',{path:'inputs/uploads'}),{code:'SESSION_NOT_FOUND'});await assert.rejects(s.app.handleTool({...context,taskId:'missing-task'},'list_files',{path:'inputs/uploads'}),{code:'TASK_NOT_FOUND'});
 const aborted=new AbortController();aborted.abort();await assert.rejects(s.app.handleTool({...context,signal:aborted.signal},'list_files',{path:'inputs/uploads'}),{code:'TASK_CANCELLED'});await assert.rejects(s.app.handleTool(context,'list_files',{path:'inputs/uploads/../bob-marker.md'}),{code:'PATH_REJECTED'});await assert.rejects(s.parent({tool:'exec_command',arguments:{}},context),{code:'PARENT_TOOL_UNAVAILABLE'});
 const spoofed=await s.app.handleTool(context,'list_files',{path:'inputs/uploads',ownerId:bob.user.id,threadId:bobThread,taskId:'foreign'});assert.deepEqual(spoofed.entries,entries);
 const running=await s.state(alice.token,threadId);assert.equal(running.queue.jobs.find(job=>job.id==='native-parent-task').status,'running');const proposals=running.queue.jobs.filter(job=>job.status==='proposed');assert.equal(proposals.length,2);assert.ok(proposals.every(job=>job.proposal.sourceTaskId==='native-parent-task'));
 const unchanged=(await s.request('/knowledgebase/demo-spec-writing-guide',{token:alice.token})).data.document;assert.equal(unchanged.sha256,before.sha256);assert.equal(unchanged.revision,before.revision);
 s.gateway.release();const done=await until(()=>s.state(alice.token,threadId),state=>state.queue.jobs.find(job=>job.id==='native-parent-task')?.status==='waiting','native parent outline');const source=done.queue.jobs.find(job=>job.id==='native-parent-task');assert.ok(names.every(name=>source.tools.some(tool=>tool.name===name&&tool.status==='completed')));
 await s.provider.observability.flush();const attributes=span=>Object.fromEntries(span.attributes.map(item=>[item.key,item.value.stringValue??item.value.doubleValue??item.value.boolValue]));
 for(const call of s.calls){const span=s.gateway.spans.find(span=>attributes(span)['gen_ai.tool.call.id']===call.call.callId);assert.ok(span);const values=attributes(span);assert.equal(values['tool.fed_bytes'],Buffer.byteLength(JSON.stringify(call.result)));assert.equal(values['tool.side_effect'],['kb_submit_revision','propose_task'].includes(call.call.tool)?'pending-proposal':'read');}
 assert.equal(source.artifacts.length,1);await assert.rejects(s.app.handleTool(context,'list_files',{path:'inputs/uploads'}),{code:'TASK_NOT_RUNNING'});
 const malformed=nativeToolSpecs.map((spec,index)=>{if(index)return spec;const {type,...withoutType}=spec;return withoutType;});assert.throws(()=>createNativeProvider({...s.config,extraTools:malformed,onToolCall:s.parent}),/Trusted extra tools require unique specifications/);
});

test('concurrent actual native parent calls keep application owner and thread scopes separate',{timeout:60000},async t=>{
 const s=await setup(t,['skill_read','list_files']),owners={};for(const username of ['alice','bob']){const auth=await s.login(username),threadId=await s.session(auth.token);owners[username]={...auth,threadId};assert.equal((await s.request(`/workspace/files?path=inputs/uploads/${username}-private.md`,{token:auth.token,method:'PUT',raw:`${username} fixture only`})).status,201);}
 await Promise.all(Object.entries(owners).map(([name,owner])=>s.submit(owner.token,owner.threadId,`${name}-source`,name)));await until(async()=>s.gateway.state.awaiting,count=>count===2,'two actual native parent turns');assert.equal(s.provider.runtimeInfo().length,2);assert.equal(new Set(s.provider.runtimeInfo().map(info=>info.pid)).size,2);
 assert.equal(s.calls.length,2);for(const [name,owner]of Object.entries(owners)){const call=s.calls.find(item=>item.context.ownerId===owner.user.id);assert.ok(call);assert.equal(call.context.threadId,owner.threadId);assert.equal(call.context.taskId,`${name}-source`);assert.notEqual(call.context.nativeThreadId,owner.threadId);const entries=JSON.parse(call.result.contentItems[0].text).entries;assert.deepEqual(entries.map(item=>item.name),[`${name}-private.md`]);}
 assert.equal(new Set(s.calls.map(call=>call.context.nativeThreadId)).size,2);assert.equal(new Set(s.calls.map(call=>call.context.turnId)).size,2);assert.deepEqual(s.gateway.errors,[]);s.gateway.release();for(const [name,owner]of Object.entries(owners))await until(()=>s.state(owner.token,owner.threadId),state=>state.queue.jobs.find(job=>job.id===`${name}-source`)?.status==='waiting','owner outline');
});
