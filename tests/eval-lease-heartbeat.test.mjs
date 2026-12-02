import test from 'node:test';
import assert from 'node:assert/strict';
import { runEvaluation } from '../app/eval/runner.mjs';

const dataset=[{id:'synthetic-long-trial',prompt:'Synthetic lease protocol question',source:'human-reviewed',
  review:{source:'human-review',reviewerId:'synthetic-protocol-review-metadata-not-gold',reviewedAt:'2026-12-01T00:00:00Z'},l1Assertions:{expectedStatus:'completed'}}];
const config={baseUrl:'http://synthetic-lease-protocol.invalid',dataset,mode:'live',slotPassword:'synthetic-slot-password',resetSecret:'synthetic-reset-secret',variant:'synthetic-variant',timeoutMs:480000,slots:['eval_slot_01']};

function protocol(t,{lost=null,pendingRenewal=false}={}){
  let taskId,states=0,leaseCalls=0,leaseId,expiresAt,renewPending=false,renewAborted=false;
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    const route=new URL(url).pathname,body=options.body?JSON.parse(options.body):{},method=options.method||'GET';
    calls.push({route,method,body,headers:options.headers});let data,status=200;
    if(route==='/health')data={mode:'native',capabilities:{evalLease:true,evalReset:true}};
    else if(route==='/auth/login')data={token:'synthetic-protocol-token'};
    else if(route==='/eval/lease'&&method==='POST'){
      leaseCalls++;
      assert.equal(body.ttlMs,300000);assert.equal(options.headers['x-eval-reset-secret'],config.resetSecret);
      assert.equal(body.leaseId,options.headers['x-eval-lease-id']);
      if(leaseCalls===1){leaseId=body.leaseId;expiresAt=Date.now()+body.ttlMs;}
      else{
        assert.equal(body.leaseId,leaseId,'renew must keep the original lease');
        assert.ok(Date.now()<expiresAt,'renew before the previous TTL expires');
        if(pendingRenewal){
          renewPending=true;
          try{await new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>{renewAborted=true;reject(new Error('synthetic renewal cancelled'));},{once:true}));}
          finally{renewPending=false;}
        }
        if(lost==='transport')throw new Error('synthetic renewal transport failure');
        if(lost==='conflict'){status=409;data={code:'EVAL_LEASE_CONFLICT'};}
        expiresAt=Date.now()+body.ttlMs;
      }
      data||={leaseId:lost==='identity'&&leaseCalls>1?'foreign-lease':leaseId,expiresAt:lost==='expired'&&leaseCalls>1?Date.now()-1:expiresAt};
    }else if(route==='/eval/lease'&&method==='DELETE'){
      assert.equal(renewPending,false,'release waits for the stopped renewal to settle');assert.equal(options.headers['x-eval-lease-id'],leaseId);
      if(lost==='conflict'){status=409;data={code:'EVAL_LEASE_CONFLICT'};}else data={released:true};
    }else if(route==='/sessions')data={id:'synthetic-protocol-thread'};
    else if(route==='/messages'){taskId=body.clientMessageId;data={accepted:true};}
    else if(route==='/state'){
      states++;t.mock.timers.tick(60000);await new Promise(setImmediate);
      if(lost==='state'){status=409;data={code:'EVAL_LEASE_REQUIRED'};}
      else data={queue:{jobs:[{id:taskId,status:lost||pendingRenewal||states>=6?'completed':'running',text:'# Synthetic protocol answer',artifacts:[]}]},
        session:{turns:[{taskId,elapsedMs:1,tools:[],usage:{inputTokens:0,outputTokens:0,estimatedCost:0,currency:'CNY',source:'native-protocol-fixture'}}]}};
    }else data={accepted:true};
    return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
  };
  return{fetchImpl,calls,get leaseCalls(){return leaseCalls;},get renewAborted(){return renewAborted;}};
}

test('a six-minute synthetic trial renews every minute with the same lease and bounded TTL',async(t)=>{
  t.mock.timers.enable({apis:['Date','setInterval'],now:Date.parse('2026-12-01T00:00:00Z')});
  const fixture=protocol(t),result=await runEvaluation({...config,fetchImpl:fixture.fetchImpl});
  assert.equal(fixture.leaseCalls,7);assert.equal(result.executionTimeoutMs,480000);assert.equal(result.leaseHeartbeatMs,60000);assert.equal(result.leaseTtlMs,300000);
  assert.equal(result.liveEvidenceComplete,false);assert.deepEqual(result.results[0].trials[0].failures,['EVAL_LIVE_USAGE_REQUIRED']);
  assert.equal(fixture.calls.filter(c=>c.route==='/eval/lease'&&c.method==='DELETE').length,1);
  const calls=fixture.leaseCalls;t.mock.timers.tick(600000);await new Promise(setImmediate);assert.equal(fixture.leaseCalls,calls,'finished trials leave no renewal timer');
});

test('renewal or task-read lease loss aborts honestly without acquiring a replacement lease',async(t)=>{
  t.mock.timers.enable({apis:['Date','setInterval'],now:Date.parse('2026-12-01T00:00:00Z')});
  for(const lost of['conflict','identity','expired','transport','state']){
    const fixture=protocol(t,{lost}),result=await runEvaluation({...config,fetchImpl:fixture.fetchImpl});
    assert.equal(result.passed,0);assert.equal(result.liveEvidenceComplete,false);assert.equal(result.results[0].trials[0].failures[0],'EVAL_LEASE_LOST',lost);
    assert.equal(fixture.leaseCalls,2);assert.equal(new Set(fixture.calls.filter(c=>c.route==='/eval/lease'&&c.method==='POST').map(c=>c.body.leaseId)).size,1);
    assert.equal(fixture.calls.filter(c=>c.route==='/tasks/cancel').length,1);
    t.mock.timers.tick(600000);await new Promise(setImmediate);assert.equal(fixture.leaseCalls,2);
    if(lost==='conflict')assert.ok(result.results[0].trials[0].failures.includes('EVAL_LEASE_RELEASE_UNCONFIRMED'));
  }
});

test('cleanup aborts an in-flight renewal before releasing the fixed slot',async(t)=>{
  t.mock.timers.enable({apis:['Date','setInterval'],now:Date.parse('2026-12-01T00:00:00Z')});
  const fixture=protocol(t,{pendingRenewal:true}),result=await runEvaluation({...config,fetchImpl:fixture.fetchImpl});
  assert.equal(fixture.renewAborted,true);assert.deepEqual(result.results[0].trials[0].failures,['EVAL_LIVE_USAGE_REQUIRED']);
  assert.equal(fixture.calls.filter(c=>c.route==='/eval/lease'&&c.method==='DELETE').length,1);
  t.mock.timers.tick(600000);await new Promise(setImmediate);assert.equal(fixture.leaseCalls,2);
});
