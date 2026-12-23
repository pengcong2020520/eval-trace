import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { login, request, startDemo, withApplication } from '../scripts/test-helpers.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { migrate } from '../app/core/migration.mjs';
import { traceConfig } from '../app/core/keys.mjs';
import { normalize, MAX_PAYLOAD } from '../app/core/telemetry.mjs';
import { pruneTraces, storeSpans } from '../app/core/trace-store.mjs';
import { redact } from '../app/observability/redaction.mjs';

const api = (base,token) => (path, body, status=200, method=body ? 'POST' : 'GET') => request(base,path,{token,body,method,status});
const traceId = 'a'.repeat(32), spanId = 'b'.repeat(16);
const attr = (key,value) => ({ key,value:typeof value === 'string' ? {stringValue:value} : {doubleValue:value} });
const batch = (...spans) => ({resourceSpans:[{resource:{attributes:[attr('service.name','searcher')]},scopeSpans:[{spans}]}]});
const child = {
  traceId:traceId.toUpperCase(), spanId:'c'.repeat(16), parentSpanId:spanId, name:'chat',
  startTimeUnixNano:'1100000000',endTimeUnixNano:'1500000000',status:{code:1},
  attributes:[
    attr('gen_ai.operation.name','chat'), attr('gen_ai.response.model','actual-model'), attr('gen_ai.usage.input_tokens',23),
    attr('gen_ai.usage.output_tokens',9),attr('gen_ai.usage.reasoning.output_tokens',4), attr('gen_ai.usage.cache_read.input_tokens',11),
    attr('gen_ai.response.time_to_first_chunk',0.15),attr('gen_ai.reasoning','must-never-surface'),
    attr('gen_ai.input.messages','[{"role":"user","content":"hello"}]'),attr('gen_ai.output.messages','answer'),
  ],
  events:[{name:'gen_ai.evaluation.result',attributes:[attr('gen_ai.evaluation.name','helpfulness'),
    attr('gen_ai.evaluation.score.value',0.8),attr('gen_ai.evaluation.explanation','cites evidence')]}],
};
const root = {
  traceId,spanId,name:'assistant',startTimeUnixNano:'1000000000',endTimeUnixNano:'2000000000',
  attributes:[attr('openinference.span.kind','AGENT'),attr('input.value','find a cabin'),
    attr('langfuse.observation.output','original'),attr('session.id','public-demo'),attr('service.version','v2')],
};

test('OTLP child-first batches, retry accounting, scores, joins and FTS updates are atomic',async () => {
  await withApplication(async ({baseUrl,dataDir}) => {
    const call = api(baseUrl,(await login(baseUrl,'admin')).token);
    assert.deepEqual(await call('/v1/traces',batch(child)),{});
    const detail = () => call('/api/v1/traces/'+traceId);
    assert.equal((await detail()).status,'waiting');
    const doc = { ...child,spanId:'d'.repeat(16),name:'lookup',events:[],attributes:[
      attr('openinference.span.kind','RETRIEVER'),attr('retrieval.documents.0.document.content','source paragraph')] };
    await call('/v1/traces',batch(root,doc,child));
    await call('/v1/traces',batch(child));
    const t = await detail();
    assert.equal(t.spans.length,3);
    assert.equal(t.status,'ok'); assert.equal(t.startMs,1000); assert.equal(t.elapsedMs,1000);
    assert.equal(t.input,'find a cabin'); assert.equal(t.output,'original'); assert.equal(t.agentVersion,'v2');
    assert.equal(t.agentId,'searcher');assert.equal(t.inputTokens,23);assert.equal(t.outputTokens,9);
    assert.equal(t.cachedInputTokens,11);assert.equal(t.reasoningTokens,4);
    assert.equal(t.scores.length,1);assert.equal(t.scores[0].value,0.8);
    assert.equal(t.model,'actual-model');
    assert.equal(t.spans.find(s => s.kind==='retrieval').output[0].content,'source paragraph');
    await call('/v1/traces',batch({...child,status:{code:2,message:'provider failed'}}));
    assert.equal((await detail()).status,'error');
    await call('/v1/traces',batch(child));
    assert.equal((await detail()).status,'ok');
    const llm=t.spans.find(s => s.kind==='generation');
    assert.equal(llm.parentSpanId,spanId);assert.equal(llm.input[0].content,'hello');
    assert.equal(llm.decodeMs,250);assert.equal(llm.ttftMs,150);
    assert.equal(t.ttftMs,250,'the trace includes the 100 ms before generation');
    const later={...child,spanId:'e'.repeat(16),startTimeUnixNano:'1800000000',endTimeUnixNano:'1900000000',
      attributes:[attr('gen_ai.operation.name','chat'),attr('latency.ttft_ms',20)],
      events:[{name:'gen_ai.evaluation.result',attributes:[attr('gen_ai.evaluation.score.value',0.1)]}]};
    await call('/v1/traces',batch(later));
    assert.equal((await detail()).ttftMs,250,'a faster later call cannot replace the first observed token');
    assert.equal((await call('/api/v1/traces?minScore=0.4&maxScore=0.6')).total,0);
    assert.equal((await call('/api/v1/traces?maxScore=0.1')).total,1);
    await call('/v1/traces',batch({...later,events:[]}));
    assert.doesNotMatch(JSON.stringify(t),/must-never-surface/);
    const search = async q => (await call('/api/v1/traces?q='+encodeURIComponent(q))).total;
    assert.equal(await search('original'),1);
    await call('/v1/traces',batch({...root,attributes:[attr('output.value','replacement')]}));
    assert.equal(await search('original'),0);assert.equal(await search('repla'),1);
    assert.equal((await call('/api/v1/traces?source=otlp&minScore=0.7&maxMs=1200&model=actual-model')).total,1);
    await call('/v1/traces',batch(child,{traceId:'zero'}),400);
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    db.exec("DELETE FROM traces;INSERT INTO traces_fts(traces_fts,rank) VALUES('integrity-check',1)");
    assert.equal(await search('replacement'),0);assert.equal(db.prepare('SELECT count(*) n FROM scores').get().n,0);
    db.close();
  });
});

test('ingest key scopes, revocation, redaction, batch conflicts and ownership',async () => {
  await withApplication(async ({baseUrl,dataDir}) => {
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    const write=await admin('/api/v1/keys',{name:'collector',scopes:['traces:write']});
    const read=await admin('/api/v1/keys',{name:'viewer',scopes:['read']});
    assert.ok(write.secret.startsWith('etk_'));
    const writer=api(baseUrl,write.secret),reader=api(baseUrl,read.secret);
    await admin('/api/v1/keys',{name:'wildcard',scopes:['admin']},400);
    await admin('/api/v1/keys',{name:'expires',scopes:['read'],expiresMs:1},400);
    const all=await admin('/api/v1/keys');assert.equal(all.items.length,2);
    assert.doesNotMatch(JSON.stringify(all),/secret|keyHash/);assert.ok(!JSON.stringify(all).includes(write.secret));
    for (const route of ['/api/v1/keys','/api/v1/traces','/api/v1/rollout/config']) await writer(route,undefined,403);
    for (const route of ['/workspace','/admin/summary','/state']) await writer(route,undefined,401);
    await reader('/api/v1/keys',undefined,403);
    const span={traceId:'api-trace',spanId:'api-span',input:'测试隐私规则',output:'Bearer '+write.secret,
      attributes:{password:'raw-password', apiKey:'raw-key', nested:'{"secret":"never-save"}'}, ownerId:'spoofed',source:'runtime'};
    await reader('/api/v1/traces',span,403);
    await writer('/api/v1/traces',span);
    const got=await reader('/api/v1/traces/api-trace');
    assert.equal(got.ownerId,'key:'+write.id);assert.equal(got.source,'http');
    assert.equal((await reader('/api/v1/traces?q='+encodeURIComponent('隐私'))).total,1);
    assert.doesNotMatch(JSON.stringify(got),/raw-password|raw-key|never-save|etk_/);
    await admin('/api/v1/traces',{spans:[{traceId:'rollback',spanId:'aaa'},span]},409);
    await admin('/api/v1/traces/rollback',undefined,404);
    await writer('/api/v1/traces',{...span,output:'x'.repeat(4*1024*1024)},413);
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    assert.equal(db.prepare("SELECT count(*) n FROM api_keys WHERE key_hash=?").get(write.secret).n,0);
    db.prepare('UPDATE api_keys SET expires_ms=1 WHERE id=?').run(read.id);db.close();
    await reader('/api/v1/traces',undefined,401);
    await admin('/api/v1/keys/'+write.id,undefined,200,'DELETE');
    await writer('/api/v1/traces',span,401);
  });
});

test('runtime turns carry observed status, owner filtering, facets and audit for unqueued access',async () => {
  await withApplication(async ({baseUrl,dataDir,provider}) => {
    const alice=(await login(baseUrl)).token, bob=api(baseUrl,(await login(baseUrl,'bob')).token);
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    await startDemo(baseUrl,alice,provider,'trace-demo');
    const listed=await api(baseUrl,alice)('/api/v1/traces?limit=1');
    assert.equal(listed.total,1);
    const route='/api/v1/traces/'+listed.items[0].traceId;
    assert.deepEqual((await bob('/api/v1/traces')).facets.model,[]);await bob(route,undefined,404);
    await api(baseUrl,alice)('/api/v1/keys',undefined,403);
    const trace=await admin(route);
    assert.equal(trace.status,'waiting');assert.equal(trace.provenance,'replay-fixture');
    assert.equal(trace.related.session[0].businessTaskId,trace.metadata.taskId);
    assert.equal(trace.related.session[0].traceId,trace.traceId);
    assert.equal(trace.analysis.impact,'unconfirmed');
    assert.equal((await admin('/api/v1/traces?businessTaskId='+trace.metadata.taskId)).total,1);
    assert.equal(trace.environment,'replay');assert.equal(trace.agentId,'doc-architect');
    assert.notEqual(trace.agentVersion,'unknown');
    assert.equal(trace.input.text,provider.scenario.prompt);assert.ok(trace.output);assert.ok(trace.spans.length);
    await admin('/api/v1/traces',{traceId:'quality',spanId:'s',input:'answer?',output:'unacceptable',
      metadata:{gates:[null,'bad',{layer:'L1',status:'passed'},{layer:'L2',status:'failed'}]}});
    const [flagged]=(await admin('/api/v1/traces?source=http')).items;
    assert.equal(flagged.status,'ok');assert.equal(flagged.failedLayer,'L2');
    const reader=await admin('/api/v1/keys',{name:'viewer',scopes:['read']});
    await api(baseUrl,reader.secret)(route,undefined,404);
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    assert.ok(db.prepare("SELECT 1 FROM platform_audit WHERE action='trace_payload_viewed'").get());
    db.exec("UPDATE users SET role='reviewer' WHERE username='bob'");db.close();
    await bob(route,undefined,403);await bob('/api/v1/traces',undefined,403);
  });
});

test('duration-only and out-of-order spans never use ingestion time or a false zero for elapsed time',async()=>{
  await withApplication(async({baseUrl})=>{
    const call=api(baseUrl,(await login(baseUrl,'admin')).token);
    const data={traceId:'history',spanId:'s',name:'sample',elapsedMs:108};
    await call('/api/v1/traces',data);
    const first=await call('/api/v1/traces/history');
    assert.equal(first.elapsedMs,108);assert.equal(first.startMs,null);
    assert.equal(first.endMs,null);assert.equal(first.spans[0].startMs,null);
    assert.equal((await call('/api/v1/traces')).items[0].startMs,null);
    await call('/api/v1/traces',{spans:[
      {...data,startMs:1000},
      {...data,spanId:'partial',parentSpanId:'s',kind:'generation',ttftMs:58,elapsedMs:28},
      {...data,spanId:'bad',parentSpanId:'s',startMs:1500,endMs:1100},
    ]});
    const final=await call('/api/v1/traces/history');
    assert.equal(final.elapsedMs,108);assert.equal(final.startMs,1000);assert.equal(final.endMs,1108);
    assert.equal(final.ttftMs,null);
    assert.equal(final.spans.find(s=>s.spanId==='bad').elapsedMs,null);
    assert.equal(final.spans.find(s=>s.spanId==='partial').elapsedMs,28);
  });
});

test('retention is bounded and respects all three references, including reversed pairwise links',() => {
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');migrate(db,redact);
  storeSpans(db,['draft','trial','pending','other','expire'].map(traceId=>normalize({traceId,spanId},redact)),{ownerId:'owner',source:'http',provenance:'external-agent',now:1});
  db.exec(`INSERT INTO datasets(id,slug,name,kind,created_ms,updated_ms) VALUES('d','d','d','regression',1,1);
    INSERT INTO dataset_items(id,dataset_id,item_key,split,input_json,source_trace_id,created_ms) VALUES('i','d','i','regression','{}','draft',1);
    INSERT INTO experiments(id,name,provenance,status,created_by,created_ms,updated_ms) VALUES('e','e','replay-fixture','ok','user',1,1);
    INSERT INTO trials(id,experiment_id,item_key,trial_index,trace_id,status,result_json) VALUES('t','e','i',0,'trial','ok','{}');
    INSERT INTO review_queue(id,trace_id,other_trace_id,created_by,created_ms) VALUES('r','pending','other','user',1);`);
  assert.equal(pruneTraces(db,{max:1}),1);
  assert.equal(db.prepare('SELECT sum(pinned) n FROM traces').get().n,4);
  db.exec("UPDATE review_queue SET status='completed';DELETE FROM dataset_items");
  assert.equal(pruneTraces(db,{max:1}),3);
  assert.equal(db.prepare('SELECT trace_id FROM traces').get().trace_id,'trial');db.close();
});

test('payload bounds retain valid UTF-8 and distinguish large context from truncation',() => {
  assert.throws(()=>traceConfig({EVAL_TRACE_INGEST_KEY:'weak'}));
  assert.throws(()=>traceConfig({EVAL_TRACE_MAX_TRACES:'-1'}));
  const large=normalize({traceId,spanId,input:'雪'.repeat(7000)},redact);
  assert.equal(large.truncated,0);assert.ok(large.bytes>16384);
  const clipped=normalize({traceId,spanId,input:'雪'.repeat(40000),output:'🧪'.repeat(40000),attributes:{filler:'a'.repeat(30000)}},redact);
  assert.equal(clipped.truncated,1);
  assert.ok(Buffer.byteLength(JSON.stringify([clipped.input,clipped.output,clipped.attributes,clipped.links]))<=MAX_PAYLOAD);
  assert.ok(clipped.output.isWellFormed());
});

test('environment key is write-only, cannot be echoed and enforces scoped ingestion', async () => {
  const saved = process.env.EVAL_TRACE_INGEST_KEY;
  const token = 'environment-only-ingestion-fixture';
  process.env.EVAL_TRACE_INGEST_KEY = token;
  try {
    await withApplication(async ({baseUrl}) => {
      const writer = api(baseUrl,token), admin = api(baseUrl,(await login(baseUrl,'admin')).token);
      await writer('/v1/traces',batch(child));
      await writer('/api/v1/traces',{traceId:'env',spanId,input:token,output:'x'.repeat(17000)});
      await writer('/api/v1/traces',undefined,403);
      await writer('/api/v1/keys',undefined,403);
      const response = await admin('/api/v1/traces/env');
      assert.equal(response.input,'[REDACTED]');
      assert.equal((await admin('/api/v1/traces?bloat=1')).total,1);
      assert.equal((await admin('/api/v1/traces?limit=1&offset=1')).items.length,1);
      await admin('/api/v1/traces?limit=999',undefined,400);
      await admin('/api/v1/traces/%xx',undefined,400);
    });
  } finally {
    if (saved === undefined) delete process.env.EVAL_TRACE_INGEST_KEY;
    else process.env.EVAL_TRACE_INGEST_KEY = saved;
  }
});

test('v0.2 WAL snapshot, annotated cases, pending review and aggregate experiments survive repeated upgrades',async t=>{
  const dataDir=mkdtempSync(join(tmpdir(),'v02-test-'));t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const file=join(dataDir,'eval-trace.sqlite'),db=new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL;'+readFileSync(new URL('./fixtures/v02.sql',import.meta.url),'utf8'));
  db.exec(`INSERT INTO users VALUES('u','owner','user','salt','abc');
    INSERT INTO sessions(id,owner_id,name,created_ms,updated_ms) VALUES('s','u','test',1,1);
    INSERT INTO tasks(owner_id,id,session_id,status,request_hash,prompt,attachments_json,storage_key,created_ms,updated_ms)
      VALUES('u','a','s','completed','hash','old prompt','[]','key',1,1);
    INSERT INTO turns VALUES('turn','u','a','s',0,0,'completed','{"mode":"replay","reply":"old reply"}','trace','span',NULL,NULL,1,1);
    INSERT INTO triage(id,owner_id,task_id,session_id,step_index,trace_id,text,reasons_json,status,created_ms)
      VALUES('q','u','a','s',0,'trace','test','[]','annotated',1),('p','u','a','s',1,'trace','test','[]','pending',1);
    INSERT INTO cases(id,queue_id,content_hash,case_json) VALUES('c','q','hash','{"verdict":0,"input":"question"}');
    INSERT INTO eval_run_records VALUES('r','label','agent','v1',NULL,'replay','replay-fixture','d','hash',2,'{}','[{"id":"c","passed":false,"total":2}]',1);
    INSERT INTO evaluation_jobs VALUES('j','offline','passed',NULL,1,1,'{}','[]');`);
  for(let i=0;i<2;i++){
    const app=createApplication({dataDir,provider:createReplayProvider()});await app.listen();await app.close();
    for(const table of ['turns','cases','traces','spans','schema_migrations','trials','dataset_items','review_queue']) {
      assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,1,table);
    }
    assert.equal(db.prepare('SELECT count(*) n FROM experiments').get().n,2);
    assert.equal(db.prepare('SELECT output_preview FROM traces').get().output_preview,'old reply');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }
  const bak=file+'.pre-v2.bak',snapshot=new DatabaseSync(bak,{readOnly:true});
  assert.equal(statSync(bak).mode & 0o777,0o600);
  assert.equal(snapshot.prepare("SELECT count(*) n FROM sqlite_master WHERE name='traces'").get().n,0);
  assert.equal(snapshot.prepare('SELECT count(*) n FROM cases').get().n,1);
  snapshot.close();db.close();
});
