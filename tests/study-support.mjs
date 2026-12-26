import {make} from './iteration-support.mjs';
import {startRequest} from '../app/observability/request-trace.mjs';
import {randomUUID} from 'node:crypto';

export function note(version='1.0.0',options={}) {
  const text=options.text??'noon';
  const doc=make(version,text,{...options,generated:'unchanged',repeat:options.repeat??1});
  const find=k=>doc.spans.find(n=>n.name===k);
  const assembly=find('assemble'),rec=find('record');
  const w=find('generate');
  if(options.limit===2){
    rec.input.limit=2;rec.output={ids:['a','b'],text:'River\nnoon'};
  }
  assembly.attributes.operator='compose';
  assembly.input.parts=[{spanId:rec.spanId}];
  if(options.suffix){
    w.output.text=options.suffix;assembly.input.parts.push({spanId:w.spanId});
  }
  doc.spans[0].metadata.requestTrace.evaluation.caseId=options.example??'S1';
  return doc;
}

export function selection(opaque=false) {
  const r=startRequest({name:'search',input:'show the new entries',sessionId:randomUUID(),businessTaskId:'list',
    agentId:'library',agentVersion:'1.0.0'});
  const pick=r.record('select',{attributes:{operator:'select'},input:{limit:2,deduplicate:'last',existing:['0'],
    items:[{id:'x',key:'0'},{id:'y',key:'1'},{id:'z',key:'2'}]},output:{ids:['y']}});
  const ctx=r.record('context',{attributes:{operator:'gather'},input:{selectionId:pick.spanId,
    documents:[{id:'y',text:'Y'},{id:'z',text:'Z'}]},output:{evidence:[{id:'y',text:'Y'}],prepared:'Y'}});
  const writer=r.record('generate',{attributes:{operator:opaque?'model':'compose',receipt:randomUUID()},
    input:{context:ctx.spanId,parts:[{spanId:ctx.spanId}]},output:{text:'Y'}});
  const assembly=r.record('assemble',{attributes:{operator:'compose'},input:{generationId:writer.spanId,parts:[{spanId:writer.spanId}]},
    output:{text:'Y'}});
  r.record('delivery',{from:{assemblyId:assembly},output:{status:'sent',text:'Y'}});
  r.record('assessment',{output:{checks:[{id:'all',dimension:'quality',label:'All results',passed:true,
    rule:{kind:'retain',value:'Z'}}]}});
  return r.finish({output:'Y'});
}
