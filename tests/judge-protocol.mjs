import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { request } from '../scripts/test-helpers.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

const api=(base,token)=>(path,body,status=200,method=body?'POST':'GET')=>request(base,'/api/v1'+path,{token,body,method,status});

// Protocol-only double, isolated database and fake credentials. No actual
// model, human labels or production admission evidence are created here.
export async function withJudgeFixture(run) {
  const dataDir=await mkdtemp(join(tmpdir(),'alignment-protocol-'));
  const calls=[];
  let first,release;
  const blocked=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{first=resolve;});
  const server=createServer(async(req,res)=>{
    let bytes='';
    for await(const chunk of req) bytes+=chunk;
    const prompt=JSON.parse(JSON.parse(bytes).messages[0].content);
    const number=calls.push({prompt,authorization:req.headers.authorization});
    if (number===1) { first();await blocked; }
    const verdict=output=>({pass:output.startsWith('accepted'),evidenceQuotes:[output]});
    const content=JSON.stringify({A:verdict(prompt.A),B:verdict(prompt.B)});
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({id:'protocol-'+number,model:'fixture',system_fingerprint:'r1',choices:[{message:{content}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const env={EVAL_JUDGE_URL:'http://127.0.0.1:'+server.address().port,EVAL_JUDGE_MODEL:'fixture',
    EVAL_JUDGE_MODEL_REVISION:'r1',EVAL_JUDGE_API_KEY:'ephemeral-judge-test-value'};
  const previous={...process.env};
  Object.assign(process.env,env);
  let app,db;
  try {
    const accounts=['admin','reviewer'].map(role=>({role,username:role,password:'ephemeral-password-'+role}));
    app=createApplication({dataDir,provider:createReplayProvider(),accounts,allowDemoAccounts:false});
    await app.listen(0);
    db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    const [admin,review]=await Promise.all(accounts.map(async({username,password})=>{
      const auth=await request(app.baseUrl,'/auth/login',{method:'POST',body:{username,password}});
      return api(app.baseUrl,auth.token);
    }));
    const submit=async(client,id,fields)=>{
      const path='/review/queue/'+id;
      const {binding,revision}=await client(path);
      await client(path+'/submit',{binding,revision,fields});
    };
    const expire=db.prepare('UPDATE review_decisions SET updated_ms=updated_ms-5100 WHERE queue_id=?');
    for(let i=0;i<50;i++) {
      const traceId='judged-'+i;
      await admin('/traces',{traceId,spanId:'s',input:'question '+i,output:(i<25?'accepted':'rejected')+' '+i});
      const {id}=await admin('/review/queue',{traceId});
      const fields={verdict:i<25?'pass':'fail',note:'private-label-note'};
      await submit(admin,id,i<25?fields:{...fields,check:'include',phrase:'accepted',correctedOutput:'accepted '+i,failureId:'F1'});
      expire.run(id);await submit(review,id,fields);expire.run(id);
    }
    const d=(await admin('/datasets')).items.find(i=>i.kind==='calibration');
    const ds='/datasets/'+d.id;
    for (const i of (await admin(ds+'/items')).items) await admin(ds+'/items/'+i.id,{split:'test'},200,'PATCH');
    const version=await admin(ds+'/versions',{});
    return await run({admin,version,db,calls,started,release,env,accounts,baseUrl:app.baseUrl});
  } finally {
    release();await app?.close();db?.close();
    await new Promise(resolve=>server.close(resolve));
    for (const key of Object.keys(env)) { if (previous[key]==null) delete process.env[key];else process.env[key]=previous[key]; }
    await rm(dataDir,{recursive:true,force:true});
  }
}
