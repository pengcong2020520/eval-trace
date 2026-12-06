import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { assertTrustedCatalogue } from '../agents/catalogue.mjs';
import { normalizeAttachments } from '../runtime/text-attachments.mjs';
import { fail, hash, identifier, sha256, snapshotJson } from '../data/contracts.mjs';

function capture(input) {
  if (!input || typeof input.text !== 'string' || !input.text.trim() || Buffer.byteLength(input.text) > 262144 || !Array.isArray(input.files || [])) fail('SHADOW_INPUT_REJECTED',400);
  if ((input.files || []).some(file=>file.kind==='image' || file.bytes || file.base64Content!==undefined)) fail('SHADOW_IMAGE_UNSUPPORTED',415);
  const files=normalizeAttachments(input.files || []).map(file=>Object.freeze({path:file.path,content:file.content,sha256:file.sha256}));
  return Object.freeze({text:input.text,files:Object.freeze(files)});
}

/** A native turn under one bootstrap-only read-only owner. It writes no application artifacts. */
export function createNativeShadowExecutor({ provider, services, shadowOwnerId }) {
  identifier(shadowOwnerId);
  if (provider?.mode!=='native' || provider.shadowReadOnly!==true || provider.shadowOwnerId!==shadowOwnerId || typeof provider.generate!=='function') fail('SHADOW_NATIVE_BOUNDARY_REQUIRED',400);
  if (provider.evidenceMode==='live-model' && provider.sandbox!=='linux-uid-read-only-native') fail('SHADOW_NATIVE_OS_ISOLATION_REQUIRED',400);
  const catalogue=assertTrustedCatalogue(provider.catalogue);
  if (!services?.capacity?.reserve || !services.rollout?.policy || !services.rollout?.assertDispatchAllowed || ['recordSession','recordTask','recordTurn','recordUsage'].some(method=>typeof services[method]!=='function')) fail('SHADOW_SERVICES_REQUIRED',400);
  return {
    shadowOwnerId,
    async run({sourceOwnerId,taskId:sourceTaskId,inputSnapshot,canaryHash,step='outline',signal}) {
      identifier(sourceOwnerId);identifier(sourceTaskId);hash(canaryHash);
      if(sourceOwnerId===shadowOwnerId) fail('SHADOW_IDENTITY_NOT_DEDICATED',403);
      if(!['outline','final'].includes(step)) fail('SHADOW_STEP_REJECTED',400);
      const captured=capture(inputSnapshot);
      signal?.throwIfAborted();
      const release=services.capacity.reserve(shadowOwnerId,{shadow:true});
      if(!release) return {ran:false,reason:'primary_capacity_reserved'};
      let task,observation;
      const started=performance.now();
      try {
        const policy=await services.rollout.policy(catalogue.agentId);
        if(policy.mode!=='shadow') return {ran:false,reason:'shadow_policy_inactive'};
        if(policy.canaryHash!==canaryHash || policy.blockedHashes?.includes(canaryHash)) fail('SHADOW_CANARY_BINDING_REJECTED',409);
        const descriptor=catalogue.byHash(canaryHash);
        if(descriptor.variant!==policy.canaryVersion || provider.descriptorHashFor(descriptor.variant)!==canaryHash) fail('SHADOW_CANARY_BINDING_REJECTED',409);
        await services.rollout.assertDispatchAllowed({agentId:catalogue.agentId,agentHash:canaryHash});
        signal?.throwIfAborted();
        const id=`shadow-${randomUUID()}`,threadId=`shadow-thread-${randomUUID()}`,createdAt=new Date().toISOString();
        task={taskId:id,threadId,variant:descriptor.variant,agentHash:canaryHash,experimentId:policy.experimentId,status:'running',isShadow:true,isEval:false,isSeed:false,sourceOwnerId,sourceTaskId,createdAt,finishedAt:null,elapsedMs:0,reviseCount:0,contractPassed:null,inputHash:sha256(JSON.stringify(captured))};
        await services.recordSession(shadowOwnerId,{id:threadId,name:'Native shadow',isShadow:true});
        await services.recordTask(shadowOwnerId,task);
        observation=provider.observability?.startStep({ownerId:shadowOwnerId,threadId,step,agentHash:canaryHash,environment:'shadow',input:{text:captured.text,attachments:captured.files.map(({path,sha256})=>({path,sha256}))}});
        const generated=await provider.generate({ownerId:shadowOwnerId,threadId,taskId:id,prompt:captured.text,step,attachments:captured.files,variant:descriptor.variant,expectedDescriptorHash:canaryHash,isShadow:true,scene:'quality',signal,observationContext:observation});
        signal?.throwIfAborted();
        const usage=generated?.usage;
        if(!usage || !Number.isFinite(usage.estimatedCost) || usage.estimatedCost<0 || !['CNY','USD'].includes(usage.currency)) fail('SHADOW_USAGE_UNPRICED',409);
        const allowed=new Set(['skill_read','read_file']);
        const contractPassed=typeof generated.text==='string' && !!generated.text.trim() && Buffer.byteLength(generated.text)<=262144 && /^#\s+\S/m.test(generated.text) && Array.isArray(generated.tools) && generated.tools.every(tool=>allowed.has(tool.name)) && generated.tools.some(tool=>tool.name==='skill_read' && tool.skillName==='spec-writer' && tool.status==='completed') && generated.agentHash===canaryHash && generated.variant===descriptor.variant;
        const trace=observation ? observation.end({accountingComplete:true,status:contractPassed?'OK':'ERROR',output:generated.text,error:contractPassed?null:{code:'SHADOW_CONTRACT_FAILED'}}) : generated.observation;
        observation=null;
        if(!trace?.snapshot || !/^[a-f0-9]{32}$/.test(trace.traceId || '')) fail('SHADOW_TRACE_REQUIRED',409);
        snapshotJson(trace.snapshot);
        const elapsedMs=Math.round(performance.now()-started);
        await services.recordTurn(shadowOwnerId,{id:randomUUID(),taskId:id,traceId:trace.traceId,stepIndex:step==='outline'?0:1,elapsedMs,snapshot:trace.snapshot,isShadow:true});
        await services.recordUsage(shadowOwnerId,{id:randomUUID(),taskId:id,cost:usage.estimatedCost,currency:usage.currency,priceKnown:true,source:provider.evidenceMode==='live-model'?'live':'fixture',isShadow:true});
        task={...task,accountingComplete:true,status:contractPassed?'completed':'failed',contractPassed,finishedAt:new Date().toISOString(),elapsedMs};
        await services.recordTask(shadowOwnerId,task);
        return {ran:true,taskId:id,threadId,variant:descriptor.variant,agentHash:canaryHash,status:task.status,contractPassed,isShadow:true,osIsolated:provider.sandbox==='linux-uid-read-only-native',artifacts:[],usage:{cost:usage.estimatedCost,currency:usage.currency,source:provider.evidenceMode==='live-model'?'live':'fixture',isShadow:true}};
      } catch(error) {
        const trace=observation?.end({status:'ERROR',error}) || error.observation;
        observation=null;
        if(task) {
          const elapsedMs=Math.round(performance.now()-started);
          if(trace?.snapshot && /^[a-f0-9]{32}$/.test(trace.traceId || '')) await services.recordTurn(shadowOwnerId,{id:randomUUID(),taskId:task.taskId,traceId:trace.traceId,stepIndex:step==='outline'?0:1,elapsedMs,snapshot:trace.snapshot,isShadow:true});
          await services.recordTask(shadowOwnerId,{...task,status:error.uncertain?'unconfirmed':signal?.aborted?'cancelled':'failed',contractPassed:false,finishedAt:new Date().toISOString(),elapsedMs,errorCode:/^[A-Z][A-Z0-9_]{1,80}$/.test(error.code || '')?error.code:'SHADOW_EXECUTION_FAILED'});
        }
        throw error;
      } finally {release();}
    },
  };
}
