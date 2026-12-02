import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,readdir,lstat,chown,readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { createNativeProvider } from '../app/runtime/native-provider.mjs';
import { createNativeShadowExecutor } from '../app/rollout/native-shadow.mjs';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { createServices } from '../app/data/services.mjs';
import { RuntimeCapacity } from '../app/rollout/shadow.mjs';
import { sha256 } from '../app/data/contracts.mjs';
import { nativeGateway } from './fixtures/native-gateway.mjs';
import { imageAttachment,visionMetadata } from './fixtures/media.mjs';

const shadowOwnerId='shadow-owner',pricing={inputPerMillion:3,cachedInputPerMillion:0.3,outputPerMillion:12,currency:'CNY'};
async function setup(t,{capacity=new RuntimeCapacity(),providerOptions={},gatewayOptions={}}={}) {
 const dataDir=await mkdtemp(path.join(os.tmpdir(),'eval-trace-shadow-native-')),gateway=await nativeGateway(gatewayOptions);let parentToolCalls=0;
 const provider=createNativeProvider({dataDir,upstreamBaseUrl:gateway.url,gatewayApiKey:'native-shadow-fixture-key',model:'native-shadow-model',requireIsolation:process.platform==='linux'&&process.getuid()===0,usageSource:'native-protocol-fixture',pricing,timeoutMs:15000,shadowOwnerId,extraTools:[{type:'function',name:'write_file',description:'Parent application write',inputSchema:{type:'object',properties:{path:{type:'string'},content:{type:'string'}}}}],onToolCall:async()=>{parentToolCalls++;throw new Error('Shadow reached parent tool');},...providerOptions});
 const services=createServices({dataDir,capacity}),catalogue=provider.catalogue;
 await services.configureRollout({id:'admin',role:'admin'},{agentId:catalogue.agentId,experimentId:'shadow-experiment',stableHash:catalogue.hashFor(catalogue.stable),canaryHash:catalogue.hashFor(catalogue.candidate),stableVersion:catalogue.stable,canaryVersion:catalogue.candidate});
 await services.rollout.advance({agentId:catalogue.agentId,actor:{id:'admin',role:'admin'}});
 const executor=createNativeShadowExecutor({provider,services,shadowOwnerId});
 t.after(async()=>{await provider.close();await services.close();await gateway.close();if(process.platform==='linux'&&process.getuid()===0){for(const name of await readdir(path.join(dataDir,'native'))){const home=path.join(dataDir,'native',name,'codex'),stat=await lstat(home).catch(()=>null);if(!stat?.isDirectory())continue;await promisify(execFile)(process.execPath,['-e','const fs=require("node:fs"),p=require("node:path");for(const name of fs.readdirSync(process.argv[1]))fs.rmSync(p.join(process.argv[1],name),{recursive:true,force:true})',home],{uid:stat.uid,gid:stat.uid,env:{}});await chown(home,0,0);}}await rm(dataDir,{recursive:true,force:true});});
 const input={sourceOwnerId:'alice',taskId:'primary-task',canaryHash:catalogue.hashFor(catalogue.candidate),inputSnapshot:{text:'Create a documentation outline. OWNER_MARKER_alice',files:[{path:'inputs/uploads/source.md',content:'reference data only',sha256:sha256('reference data only')}]} };
 return {dataDir,gateway,provider,services,catalogue,executor,input,parentToolCalls:()=>parentToolCalls};
}
const inventory=body=>(body.tools || []).flatMap(tool=>tool.type==='namespace'?tool.tools:[tool]).map(tool=>tool.name);

test('actual native shadow binds candidate, reads immutable snapshots and records only its dedicated ledger',{timeout:60000},async t=>{
 const s=await setup(t),result=await s.executor.run(s.input);
 assert.equal(result.ran,true);assert.equal(result.contractPassed,true);assert.equal(result.variant,s.catalogue.candidate);assert.deepEqual(result.artifacts,[]);assert.equal(s.parentToolCalls(),0);
 for(const request of s.gateway.requests)assert.deepEqual(inventory(request.body).sort(),['read_file','skill_read']);
 const tasks=s.services.store.rows('SELECT data FROM tasks'),turns=s.services.store.rows('SELECT data FROM turns'),usage=s.services.store.rows('SELECT data FROM usage'),sessions=s.services.store.rows('SELECT data FROM sessions');
 assert.equal(tasks.length,1);assert.equal(tasks[0].ownerId,shadowOwnerId);assert.equal(tasks[0].isShadow,true);assert.equal(tasks[0].status,'completed');assert.equal(tasks[0].agentHash,s.input.canaryHash);assert.equal(tasks[0].experimentId,'shadow-experiment');assert.equal(tasks[0].sourceTaskId,'primary-task');
 assert.equal(turns.length,1);assert.equal(turns[0].isShadow,true);assert.ok(Number.isInteger(turns[0].elapsedMs));assert.ok(Number.isInteger(tasks[0].elapsedMs));assert.equal(sessions[0].isShadow,true);assert.equal(usage[0].isShadow,true);assert.equal(usage[0].source,'fixture');assert.equal(usage[0].taskId,result.taskId);assert.match(usage[0].id,/^[a-f0-9-]{36}$/);
 assert.equal((await s.services.budgetUsage(shadowOwnerId)).requests,0);assert.equal(s.services.capacity.active.size,0);
 assert.equal((await s.services.store.cohort(s.catalogue.agentId))[0].isShadow,true);
 await assert.rejects(lstat(path.join(s.dataDir,'workspaces')),{code:'ENOENT'});
 await s.provider.generate({ownerId:'alice',threadId:'primary-thread',taskId:'primary-after-shadow',prompt:'Primary outline',step:'outline',attachments:[]});
 assert.ok(s.gateway.requests.slice(-2).every(request=>inventory(request.body).includes('write_file')));
});

test('queued primary work and reserved capacity prevent shadow dispatch without creating a ledger',{timeout:60000},async t=>{
 const s=await setup(t);s.services.capacity.primaryQueueDepth=1;
 assert.deepEqual(await s.executor.run(s.input),{ran:false,reason:'primary_capacity_reserved'});s.services.capacity.primaryQueueDepth=0;
 const releases=['alice','bob','carol'].map(owner=>s.services.capacity.reserve(owner));assert.deepEqual(await s.executor.run(s.input),{ran:false,reason:'primary_capacity_reserved'});
 releases.forEach(release=>release());assert.equal(s.gateway.requests.length,0);assert.equal(s.services.store.rows('SELECT data FROM tasks').length,0);
});

test('native shadow rejects mixed owners, hashes, corrupt text and binary images before dispatch',{timeout:60000},async t=>{
 const s=await setup(t);
 await assert.rejects(s.executor.run({...s.input,sourceOwnerId:shadowOwnerId}),{code:'SHADOW_IDENTITY_NOT_DEDICATED'});
 await assert.rejects(s.executor.run({...s.input,canaryHash:s.catalogue.hashFor(s.catalogue.stable)}),{code:'SHADOW_CANARY_BINDING_REJECTED'});
 const file=s.input.inputSnapshot.files[0];await assert.rejects(s.executor.run({...s.input,inputSnapshot:{...s.input.inputSnapshot,files:[{...file,content:'tampered'}]}}),{code:'ATTACHMENT_CHANGED'});
 await assert.rejects(s.executor.run({...s.input,inputSnapshot:{...s.input.inputSnapshot,files:[{...file,path:'inputs/uploads/../escape.md'}]}}),{code:'ATTACHMENT_PATH_REJECTED'});
 await assert.rejects(s.executor.run({...s.input,inputSnapshot:{...s.input.inputSnapshot,files:[imageAttachment()]}}),{code:'SHADOW_IMAGE_UNSUPPORTED'});
 assert.equal(s.gateway.requests.length,0);assert.equal(s.services.capacity.active.size,0);assert.equal(s.services.store.rows('SELECT data FROM tasks').length,0);
});

test('bootstrap owner restriction cannot be forged by a primary turn or image-capable model',{timeout:60000},async t=>{
 const s=await setup(t,{providerOptions:{supportsImages:true,modelMetadata:visionMetadata('native-shadow-model')}});
 await assert.rejects(s.provider.generate({ownerId:'alice',threadId:'t',taskId:'x',step:'outline',attachments:[],prompt:'test',isShadow:true}),{code:'SHADOW_IDENTITY_NOT_DEDICATED'});
 await assert.rejects(s.provider.generate({ownerId:shadowOwnerId,threadId:'t',taskId:'x',step:'outline',attachments:[imageAttachment()],prompt:'test'}),{code:'SHADOW_IMAGE_UNSUPPORTED'});
 assert.equal(s.gateway.requests.length,0);
 assert.throws(()=>createNativeShadowExecutor({provider:{...s.provider,shadowReadOnly:false},services:s.services,shadowOwnerId}),{code:'SHADOW_NATIVE_BOUNDARY_REQUIRED'});
});

test('unpriced shadow is recorded as failed without fabricated zero usage and releases capacity',{timeout:60000},async t=>{
 const s=await setup(t,{providerOptions:{pricing:null}});
 await assert.rejects(s.executor.run(s.input),{code:'SHADOW_USAGE_UNPRICED'});
 const task=s.services.store.rows('SELECT data FROM tasks')[0];assert.equal(task.status,'failed');assert.equal(task.isShadow,true);assert.equal(task.contractPassed,false);assert.equal(task.errorCode,'SHADOW_USAGE_UNPRICED');assert.equal(s.services.store.rows('SELECT data FROM usage').length,0);assert.equal(s.services.store.rows('SELECT data FROM turns').length,1);assert.equal(s.services.capacity.active.size,0);
});

test('snapshot capture survives caller mutation while native contract failures remain shadow failures',{timeout:60000},async t=>{
 const s=await setup(t),originalPolicy=s.services.rollout.policy.bind(s.services.rollout);let afterCapture;
 const gate=new Promise(resolve=>afterCapture=resolve);let entered;const enteredPolicy=new Promise(resolve=>entered=resolve);
 s.services.rollout.policy=async(...args)=>{entered();await gate;return originalPolicy(...args);};
 const run=s.executor.run(s.input);await enteredPolicy;s.input.inputSnapshot.text='MUTATED_OUTSIDE';s.input.inputSnapshot.files[0].content='MUTATED_OUTSIDE';afterCapture();const result=await run;
 assert.equal(result.contractPassed,true);assert.equal(JSON.stringify(s.gateway.requests).includes('MUTATED_OUTSIDE'),false);assert.ok(JSON.stringify(s.gateway.requests).includes('reference data only'));
 const generate=s.provider.generate;s.provider.generate=async input=>{const answer=await generate(input);return {...answer,tools:[...answer.tools,{name:'write_file',status:'completed'}]};};
 const invalid=await s.executor.run({...s.input,inputSnapshot:{text:'Outline',files:[]}});assert.equal(invalid.contractPassed,false);assert.equal(invalid.status,'failed');assert.equal(s.parentToolCalls(),0);assert.equal(s.services.capacity.active.size,0);
 const tasks=s.services.store.rows('SELECT data FROM tasks');assert.equal(tasks.length,2);assert.ok(tasks.every(task=>task.isShadow));assert.equal(s.services.store.rows('SELECT data FROM usage').length,2);
});

test('cancelling an actual native shadow preserves uncertainty and frees shared capacity',{timeout:60000},async t=>{
 const s=await setup(t,{gatewayOptions:{delayMs:100}}),controller=new AbortController();
 const running=s.executor.run({...s.input,signal:controller.signal}),observed=running.then(()=>({completed:true}),error=>({error}));
 for(let i=0;i<200&&!s.gateway.requests.length;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(s.gateway.requests.length);controller.abort();const result=await observed;
 assert.equal(result.completed,undefined);assert.equal(result.error.uncertain,true);const task=s.services.store.rows('SELECT data FROM tasks')[0];assert.equal(task.status,'unconfirmed');assert.equal(task.contractPassed,false);assert.equal(s.services.capacity.active.size,0);assert.equal(s.provider.runtimeInfo().length,0);assert.equal(s.services.store.rows('SELECT data FROM usage').length,0);
});
