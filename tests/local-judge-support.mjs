import {once} from 'node:events';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {startRequest} from '../app/observability/request-trace.mjs';
import {withApplication,request,login} from '../scripts/test-helpers.mjs';

export const text='First line.\nSecond answer.';
export function fixture({previous,output=text,input='Which line?',send=true}={}) {
  const r=startRequest({sessionId:previous?.sessionId??randomUUID(),businessTaskId:'docs',
    name:'test',position:previous?2:1,previous,input});
  r.record('draft',{output:{text:'do not grade this draft'}});
  if(send)r.record('delivery',{output:{text:output,status:'sent'}});
  return r.finish({output:send?output:null,status:send?'OK':'ERROR'});
}

export async function useJudge(fn) {
  const mock={calls:[],tags:0,respond:r=>r,revision:'a'.repeat(64)};
  const server=createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags'){
      mock.tags++;
      return res.end(JSON.stringify({models:[{name:'stand-in',digest:mock.revision}]}));
    }
    const chunks=[];for await(const c of req)chunks.push(c);
    if(req.url!=='/api/chat'){res.writeHead(404);return res.end()}
    mock.calls.push({body:JSON.parse(Buffer.concat(chunks)),auth:req.headers.authorization});
    const result=await mock.respond({model:'stand-in',done:true,done_reason:'stop',
      created_at:new Date(Date.UTC(2026,1,1,1,0,mock.calls.length)).toISOString(),
      prompt_eval_count:500,eval_count:45,
      message:{role:'assistant',content:JSON.stringify({
        d1:{score:3,segment:2,comment:'Contains the line'},
        d2:{score:1,segment:1,comment:'Too many lines'},
      })}},res);
    if(!res.writableEnded)res.end(JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const profile={port:server.address().port,model:'stand-in',revision:mock.revision,max:3,rubric:'excerpt v2',
    dimensions:[{id:'Match',criterion:'Includes requested line',threshold:3},{id:'Form',criterion:'One line',threshold:2}]};
  try {
    await withApplication(async({baseUrl,app,dataDir})=>{
      const {token}=await login(baseUrl,'admin');
      const api=(path,body,status=200)=>request(baseUrl,'/api/v1'+path,{body,status,token,method:body?'POST':'GET'});
      async function save(doc=fixture()){
        const {requests}=await api('/traces',doc);
        const url='/traces/'+doc.traceId;
        const {evidenceHash}=requests[0];
        return {url,doc,requests,body:{evidenceHash},judge:(status)=>api(url+'/judge',{evidenceHash},status)};
      }
      await fn({baseUrl,api,save,mock,profile,app,dataDir});
    },{localJudge:profile});
  } finally {server.closeAllConnections();await new Promise(r=>server.close(r))}
}
