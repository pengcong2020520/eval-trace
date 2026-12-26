import { api, ApiError } from './api';
import type { StreamEvent } from './hooks';

export interface FileRef {path:string;sha256:string}
export interface TextFile extends FileRef {content:string}
interface SampleText {zh:string; en:string}
export interface Scenario {
  prompt:string; revision:string; attachments:TextFile[];
  regressionExample?:{failedOutput:SampleText; correctedOutput:SampleText; assertions:Record<string,unknown>};
}
export interface SessionInfo {id:string;name:string}

interface Turn {
  id:string;taskId:string;stepIndex:number;traceId:string;status:string;reply?:string;elapsedMs:number;reviseCount:number;
}
export interface Job {
  taskId:string;threadId:string;stepIndex:number;stepId:string;totalSteps:number;updatedAt:number;reviseCount:number;
  prompt:string;status:string;revision?:string;partialTurnId:string|null;partialReply?:string;
  artifacts?:FileRef[];error?:unknown;proposal?:unknown;
}
export interface RunState {
  session:SessionInfo & {turns:Turn[]};
  queue:{jobs:Job[]};
}

export function reduceEvent(old:RunState|undefined,event:StreamEvent,thread:string,owner:string) {
  if (event.type==='state') {
    const next=event.data as RunState;
    if(next?.session?.id!==thread||!Array.isArray(next.queue?.jobs)||!Array.isArray(next.session.turns))return old;
    if(old?.session.id===thread && old.queue.jobs.some(job=>{
      const refreshed=next.queue.jobs.find(i=>i.taskId===job.taskId);
      return !refreshed||refreshed.updatedAt<job.updatedAt||
        (refreshed.status==='running'&&job.status==='running'&&refreshed.updatedAt===job.updatedAt&&
        (refreshed.partialReply?.length||0)<(job.partialReply?.length||0));
    })) return old;
    return next;
  }
  if(event.type!=='delta'||!old||old.session.id!==thread)return old;
  const delta=event.data as {taskId:string;threadId:string;ownerId:string;turnId:string;text:string};
  if(delta?.threadId!==thread||delta.ownerId!==owner||!delta.turnId||typeof delta.text!=='string')return old;
  const index=old.queue.jobs.findIndex(j=>j.taskId===delta.taskId&&j.threadId===thread&&j.status==='running');
  if(index<0)return old;
  const job=old.queue.jobs[index];
  if(job.partialTurnId&&job.partialTurnId!==delta.turnId || old.session.turns.some(t=>t.id===delta.turnId))return old;
  const jobs=old.queue.jobs.slice();
  jobs[index]={...job,partialTurnId:delta.turnId,partialReply:(job.partialReply||'')+delta.text};
  return {...old,queue:{jobs}};
}

export async function sum(text:string) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
}
export async function upload(file:TextFile) {
  if(await sum(file.content)!==file.sha256)throw new ApiError('HASH_MISMATCH');
  const suffix='?path='+encodeURIComponent(file.path);
  try {
    const saved=await api<FileRef>('/workspace/files'+suffix,{method:'PUT',body:file.content,raw:true});
    if(saved.sha256!==file.sha256||saved.path!==file.path)throw new ApiError('HASH_MISMATCH');
  } catch(e) {
    if(!(e instanceof ApiError)||e.status!==409)throw e;
    const existing=await api<TextFile>('/workspace/read'+suffix);
    if(existing.sha256!==file.sha256||existing.content!==file.content)throw new ApiError('FILE_CONFLICT');
  }
  return {path:file.path,sha256:file.sha256};
}
export async function send(threadId:string,text:string,files:FileRef[]) {
  // Persist only the idempotency key and digest, not a second copy of the message.
  const key='eval-trace-pending:'+threadId;
  const digest=await sum(JSON.stringify([text,files]));
  const [previous,id]=(sessionStorage.getItem(key)??'').split(':');
  const clientMessageId=previous===digest&&id?id:crypto.randomUUID();
  sessionStorage.setItem(key,digest+':'+clientMessageId);
  const result=await api<{taskId:string}>('/messages',{body:{
    text,threadId,clientMessageId,attachments:files.map(f=>f.path),
  }});
  sessionStorage.removeItem(key);
  return result.taskId;
}
export async function verifiedPreview(file:FileRef) {
  const result=await api<{url:string;sha256:string;expiresAt:number}>('/previews',{body:{path:file.path}});
  const url=new URL(result.url,location.origin);
  if(url.origin!==location.origin||url.username||url.password||!/^\/preview\/[\w.-]+$/.test(url.pathname)
    ||result.sha256!==file.sha256)throw new ApiError('HASH_MISMATCH');
  const response=await fetch(url,{cache:'no-store',credentials:'omit',redirect:'error'});
  if(!response.ok)throw new ApiError('PREVIEW_EXPIRED');
  const bytes=await response.arrayBuffer();
  const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if(await sum(content)!==file.sha256)throw new ApiError('HASH_MISMATCH');
  return {content,expiresAt:result.expiresAt};
}
