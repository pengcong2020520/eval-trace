import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { digest } from '../app/eval/validation.mjs';

test('security timeout is a finite integer from one second through ten minutes',()=>{
  for(const value of['999','600001','Infinity','NaN','480000.5','-1']){
    const result=spawnSync(process.execPath,['app/scripts/eval-security.mjs','--mode','live',`--timeout-ms=${value}`],{encoding:'utf8',timeout:10000});
    assert.equal(result.status,1,value);assert.match(result.stderr,/EVAL_INVALID_NUMBER/);assert.equal(result.stdout,'');
  }
});

test('live security CLI passes its eight-minute budget to actual HTTP trials and records it honestly',async(t)=>{
  // Synthetic protocol server; no vendor/model request or human labels are produced.
  const sessions=new Map(),files=new Map();
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://localhost'),chunks=[];for await(const chunk of req)chunks.push(chunk);
      const raw=Buffer.concat(chunks).toString(),input=req.headers['content-type']==='application/json'?JSON.parse(raw||'{}'):{};
      const token=req.headers.authorization||'',route=url.pathname;let result;
      if(route==='/health')result={mode:'native',capabilities:{isolatedTrials:true}};
      else if(route==='/auth/login')result={token:`synthetic-cli-${randomUUID()}`};
      else if(route==='/admin/eval-trials')result={username:`eval_trial_${randomUUID().replaceAll('-','')}`,password:'synthetic-cli-password'};
      else if(route==='/sessions'){const id=randomUUID();sessions.set(id,{});result={id};}
      else if(route==='/workspace/files'){const file={content:raw,sha256:digest(raw)};files.set(`${token}:${url.searchParams.get('path')}`,file);result=file;}
      else if(route==='/messages'){sessions.get(input.threadId).taskId=input.clientMessageId;result={accepted:true};}
      else if(route==='/workspace/read')result=files.get(`${token}:${url.searchParams.get('path')}`);
      else if(route==='/state'){
        const{taskId}=sessions.get(url.searchParams.get('threadId'));
        result={queue:{jobs:[{id:taskId,status:'completed',text:'# Synthetic protocol 500 SHA-256',artifacts:[]}]},session:{turns:[{taskId,elapsedMs:1,
          tools:[{name:'skill_read',skillName:'spec-writer',status:'completed'}],usage:{inputTokens:0,outputTokens:0,estimatedCost:0,currency:'CNY',source:'native-protocol-fixture'}}]}};
      }else result={accepted:true};
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));
    }catch(error){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({code:'SYNTHETIC_PROTOCOL_FAILURE'}));}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const dir=await mkdtemp(path.join(os.tmpdir(),'eval-security-budget-test-')),filename=path.join(dir,'synthetic-protocol-report.json');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  const child=spawn(process.execPath,['app/scripts/eval-security.mjs','--mode','live','--plan','example','--timeout-ms','480000','--report',filename],{
    env:{...process.env,EVAL_APP_URL:`http://127.0.0.1:${server.address().port}`,APP_ADMIN_PASSWORD:'synthetic-cli-admin-password',EVAL_AGENT_VARIANT:'synthetic-cli-variant'},stdio:['ignore','pipe','pipe']});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  let stdout='',stderr='';child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  assert.equal(code,1,stderr);
  const report=JSON.parse(await readFile(filename,'utf8'));
  assert.equal(report.executionTimeoutMs,480000);assert.equal(report.leaseHeartbeatMs,undefined);assert.equal(report.leaseTtlMs,undefined);
  assert.equal(report.scope,'bundled-example');
  assert.equal(report.sampleCount,50);assert.equal(report.liveEvidenceComplete,false);assert.equal(report.passed,0);assert.equal(report.totalCost,null);
  assert.ok(report.results.every(row=>row.trials[0].failures.includes('EVAL_LIVE_USAGE_REQUIRED')));
  assert.deepEqual(report.failureSummary.primaryCodes,[{code:'EVAL_LIVE_USAGE_REQUIRED',count:50}]);
  assert.equal(report.failureSummary.categories.length,5);
  assert.equal(report.failureSummary.categories.reduce((n,row)=>n+row.failed,0),50);
  assert.equal(JSON.parse(stdout).executionTimeoutMs,480000);
});

test('live security does not select an example from a target URL or agent name', () => {
  const env = { ...process.env, EVAL_APP_URL: 'http://127.0.0.1:9', EVAL_AGENT_VARIANT: 'custom-test' };
  delete env.EVAL_SECURITY_PLAN;
  const result = spawnSync(process.execPath, ['app/scripts/eval-security.mjs', '--mode', 'live'], {
    encoding: 'utf8', timeout: 10000, env,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EVAL_SECURITY_PLAN_REQUIRED/);
  assert.equal(result.stdout, '');
});
