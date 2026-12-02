import { mkdtemp,cp,rm,readFile,mkdir,writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { request,login,waitForTask } from './test-helpers.mjs';
const root=await mkdtemp(path.join(os.tmpdir(),'eval-trace-backup-')),source=path.join(root,'source'),restored=path.join(root,'restored');let app;
try{const provider=createReplayProvider();app=createApplication({dataDir:source,provider});await app.listen();let {token}=await login(app.baseUrl);const {id:threadId}=await request(app.baseUrl,'/sessions',{token,method:'POST',body:{},status:201});const taskId='backup-workflow';await request(app.baseUrl,'/messages',{token,method:'POST',body:{threadId,clientMessageId:taskId,text:provider.scenario.prompt},status:202});await waitForTask(app.baseUrl,token,threadId,taskId,'waiting');await request(app.baseUrl,'/tasks/confirm',{token,method:'POST',body:{threadId,taskId},status:202});const completed=await waitForTask(app.baseUrl,token,threadId,taskId,'completed');const artifact=completed.task?.artifacts?.[0] || completed.artifacts?.[0];
 const before=await request(app.baseUrl,'/state?threadId='+threadId,{token});const file=before.queue.jobs.find(job=>job.id===taskId).artifacts[0];const original=await request(app.baseUrl,'/workspace/read?path='+encodeURIComponent(file.path),{token});await app.close();app=null;
 await cp(source,restored,{recursive:true,preserveTimestamps:true});app=createApplication({dataDir:restored,provider:createReplayProvider()});await app.listen();({token}=await login(app.baseUrl));const state=await request(app.baseUrl,'/state?threadId='+threadId,{token});assert.equal(state.queue.jobs.find(job=>job.id===taskId).status,'completed');assert.equal(state.session.turns.length,2);const recovered=await request(app.baseUrl,'/workspace/read?path='+encodeURIComponent(file.path),{token});assert.equal(recovered.sha256,original.sha256);assert.equal(createHash('sha256').update(recovered.content).digest('hex'),original.sha256);
 await mkdir('artifacts',{recursive:true});await writeFile('artifacts/backup-restore.json',JSON.stringify({status:'passed',source:'actual-stopped-local-store-copy-with-protocol-fixture',artifactSha256:original.sha256,sessionRestored:true,turnsRestored:2,taskNotRerun:true,livePostgresBackup:false},null,2));console.log('BACKUP PASS: stopped store copy -> same session/turns -> same artifact hash -> no automatic rerun');
}finally{await app?.close();await rm(root,{recursive:true,force:true});}
