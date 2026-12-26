import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { startRequest } from '../app/observability/request-trace.mjs';

const queue='/review/queue';
const failure={verdict:'fail',failureId:'F1',note:'Lost location',phrase:'River',check:'include',correctedOutput:'River at noon'};
const review=async(api,path,fields)=>{
  const {binding,revision}=await api(path);
  return api(path+'/submit',{binding,revision,fields});
};
const expire=db=>db.exec('UPDATE review_decisions SET updated_ms=updated_ms-6000');
const run=fn=>withApplication(async({baseUrl,dataDir})=>{
  const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
  db.exec("PRAGMA foreign_keys=ON; UPDATE users SET role='reviewer' WHERE username='bob'");
  const connect=async name=>{
    const {token}=await login(baseUrl,name);
    return (path,body,status=200,method=body?'POST':'GET')=>request(baseUrl,'/api/v1'+path,{token,body:body??undefined,method,status});
  };
  try{await fn(db,await connect('admin'),await connect('bob'),await connect('alice'),baseUrl);}
  finally{db.close();}
});
const gates=['L1','L2'].map(layer=>({layer,status:'passed'}));
function make(version='1.0.0',text='noon',opts={}) {
  const {previous,sessionId=randomUUID(),input='When does River open?',rule=true,receipt=true,trial=1}=opts;
  const r=startRequest({input,name:'Store',agentId:'store',agentVersion:version,agentHash:opts.digest,
    businessTaskId:opts.task??'visit',sessionId,position:previous?2:1,previous,receiptRequired:true,
    startMs:opts.start??Date.now()-10000});
  r.record('profile',{output:{facts:['River','noon']}});
  const rec=r.record('record',{attributes:{operator:'tail'},input:{limit:1,
    items:[{id:'a',text:'River'},{id:'b',text:'noon'}]},output:{ids:['b'],text:'noon'}});
  const writer=r.record('generate',{attributes:{receipt:opts.generationReceipt??randomUUID()},output:{text:opts.generated??'noon'}});
  r.record('assemble',{input:{recordId:rec.spanId,generationId:writer.spanId},output:{text}});
  if(receipt)r.record('delivery',{output:{text,status:'sent'}});
  if(opts.negative)r.record('feedback',{output:{helpful:false,revisions:3}});
  for(const [score,quote] of opts.judges??[])r.record('judge',{output:{ratings:[{id:'facts',score}],quote}});
  r.record('assessment',{output:{checks:[{id:'facts',label:'Keep location',dimension:'facts',
    passed:opts.judges?null:true,...(rule?{rule:{kind:'retain',value:'River'}}:{})}]}});
  const evaluation={series:'stores',caseId:'S1',topic:'opening',channel:opts.channel??'chat',
    cohort:opts.cohort??'v'+version,trial,repeat:opts.repeat,origin:opts.origin??'observed'};
  return r.finish({output:opts.output??text,metadata:{gates:opts.gates??gates},total:opts.total??(previous?2:1),evaluation});
}

export async function confirm(db,admin,bob,trace,fields=failure) {
  const id=(await admin('/badcases/'+trace.traceId)).queueId;
  await review(admin,queue+'/'+id,fields);expire(db);
  await review(bob,queue+'/'+id,{verdict:'fail',note:'independently reviewed'});expire(db);
  return admin('/badcases/'+trace.traceId);
}
export {make,run,expire,queue,review,failure,gates};
