import {randomUUID} from 'node:crypto';
import {startRequest} from '../app/observability/request-trace.mjs';

export function example() {
  return {series:randomUUID(),cohort:'alpha',repeat:3,model:'writer',revision:'writer-build',
    agent:{id:'editor',version:'1.0',hash:'fixed-build'},conditions:{temperature:0.4},
    scenarios:[{caseId:'excerpt',topic:'Editing',initialHistory:[{role:'user',content:'Keep it short.'}],
      inputs:['Name the line.','Now expand it.']}]};
}
export function approve(mock) {
  mock.respond=r=>{
    const d=JSON.parse(r.message.content);
    d.d2.score=2;
    r.message.content=JSON.stringify(d);
    return r;
  };
}
export function response({sessionId,position,input,previous,seed,trial},opts={}) {
  const r=startRequest({sessionId,businessTaskId:sessionId,position,input,previous,name:'Edit',
    agentId:'editor',agentVersion:'1.0',agentHash:'fixed-build'});
  if(opts.failed){
    r.record('draft',{status:'ERROR',errorCode:'NO_OUTPUT'});
    return r.finish({status:'ERROR',output:null,errorCode:'NO_OUTPUT'});
  }
  const text='Draft '+trial+'.\nSecond answer.';
  const writer=r.record('generate',{model:'writer',output:{text},
    attributes:{receipt:randomUUID(),modelRevision:'writer-build',seed,...opts}});
  const assembly=r.record('assemble',{output:{text},from:{generationId:writer}});
  r.record('delivery',{output:{status:'sent',text},from:{assemblyId:assembly}});
  return r.finish({output:text});
}
