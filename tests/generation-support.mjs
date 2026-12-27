import {randomUUID} from 'node:crypto';
import {startRequest} from '../app/observability/request-trace.mjs';
import {json,hash} from '../app/core/contracts.mjs';

export function recorded({prefix='[x] ',input='What time?',goal='keep',text='Tuesday',value='Tuesday at noon'}={}){
  const b=startRequest({agentId:'clock',agentVersion:'1.0',name:'Clock',input,
    sessionId:randomUUID(),businessTaskId:randomUUID()});
  const model='test-only',settings=hash('unit'),instructions=hash('guide'),evaluator=hash('v1');
  const request={goal,format:'brief'},field='goal',replacement='full';
  const attrs={settings,instructions,payload:hash(json(request)),receipt:randomUUID()};
  const w=b.record('generate',{model,attributes:attrs,output:{text}});
  const rendered=prefix+text;
  const a=b.record('assemble',{input:{generationId:w.spanId},output:{local:{prefix},text:rendered}});
  b.record('delivery',{from:{assemblyId:a},output:{text:rendered,status:'sent'}});
  b.record('assessment',{attributes:{version:evaluator},output:{checks:[
    {id:'time',dimension:'facts',label:'Time',rule:{kind:'retain',value:'noon'},passed:true}]}});
  const doc=b.finish({output:rendered});
  const arm=(v,t)=>({model,receipt:randomUUID(),settings,instructions,evaluator,payload:hash(json({...request,goal:v})),
    text:t,checks:[{id:'time',passed:t.includes('noon')}],status:'scored'});
  const change={writerId:w.spanId,scope:'raw',pair:{
    input:{writerId:w.spanId,request,field,replacement,evaluator,criteria:['time']},
    output:{control:arm(goal,text),variant:arm(replacement,value)}}};
  return {doc,change,path:'/studies/'+doc.traceId,original:rendered,variant:prefix+value};
}

export function ballots(text,scores=[[2,2],[2,2]],question='What time?'){
  const rubric='Blind rubric',task='Review the answer';
  const input=hash(json([rubric,{task,dialogue:[['user',question],['ai',text]]}]));
  return {rubric,task,maxScore:2,dimensions:['detail','accuracy'].map(name=>({name,minimum:2,blocking:true})),
    votes:scores.map((v,i)=>({model:i?'reviewer':'test-only',input,receipt:randomUUID(),quote:text,scores:v}))};
}
