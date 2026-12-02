import { createHash } from 'node:crypto';
import { sanitizeGoModel } from '../gateway/go-proxy.mjs';
/** Bootstrap input only. The trusted sidecar is the same configured billing boundary. */
export async function loadGoModelMetadata({baseUrl,parentKey,model,fetchImpl=fetch}) {
 const url=new URL(baseUrl);if(url.username || url.password || url.search || url.hash || !['http:','https:'].includes(url.protocol))throw new Error('Invalid configured Go gateway');
 const session=createHash('sha256').update('eval-trace-go-capability-bootstrap').digest('hex');
 const response=await fetchImpl(`${baseUrl.replace(/\/$/,'')}/models`,{headers:{authorization:`Bearer ${parentKey}`,'x-opencode-session':session,'user-agent':'eval-trace/0.2.0'},signal:AbortSignal.timeout(10000),redirect:'error'});
 if(!response.ok || !/^application\/json/.test(response.headers.get('content-type') || ''))throw new Error('Go model capability lookup failed');
 let text='';for await(const bytes of response.body){text+=new TextDecoder().decode(bytes);if(Buffer.byteLength(text)>1048576)throw new Error('Go model capability response too large');}
 const body=JSON.parse(text),matches=body.data?.filter(entry=>entry.id===model);if(matches?.length!==1)throw new Error('Configured Go model is unavailable');
 const entry=sanitizeGoModel(matches[0],model,[parentKey]);
 const inputs=entry.modalities?.input || [];if(!inputs.includes('text'))throw new Error('Configured Go model does not support text');
 const evidenceId=createHash('sha256').update(JSON.stringify(entry)).digest('hex');
 return {metadata:{[model]:{modelId:model,inputs:['text',...(inputs.some(value=>value.startsWith('image/'))?['image']:[])],verified:true,source:'official-provider-metadata',evidenceId}},supportsImages:inputs.some(value=>value.startsWith('image/')),entry,evidenceId};
}
