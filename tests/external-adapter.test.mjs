import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as tick } from 'node:timers/promises';
import { login, request } from '../scripts/test-helpers.mjs';
import { digest } from '../app/eval/validation.mjs';
import { createExternalAdapter, MAX_EXTERNAL_AGENT_TIMEOUT_MS, resolveExternalAgentTimeoutMs } from '../app/runtime/external-adapter.mjs';
import { createApplication } from '../app/server/application.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const usage = { inputTokens: 10, outputTokens: 5, estimatedCost: 0.001, currency: 'USD' };
async function pack(root, steps) {
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'role.md'), 'Write a concise Markdown answer.');
  await writeFile(path.join(root, 'agent.json'), JSON.stringify({
    schemaVersion: '2.0', agent: { id: 'external-writer', name: 'External writer', version: '1.0.0' },
    role: 'role.md', skills: [], tools: ['read_file'], execution: { sandbox: 'read-only', approvalPolicy: 'never', nativeShell: false, nativeFileWrite: false },
    workflow: { id: 'write-external', steps: steps.map((id, index) => ({ id, confirm: index < steps.length - 1, writes: [index === steps.length - 1 ? 'outputs' : 'drafts'], checks: ['file-exists', 'format'] })) },
    scenes: { quality: { maxOutputTokens: 1024 } },
  }));
  return loadVersionedCatalogue({ root });
}
async function serve(t, handler) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const reply = await handler(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(reply));
    } catch { res.writeHead(500); res.end('{}'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}/agent`;
}
async function appFor(t, provider) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-test-'));
  const app = createApplication({ dataDir, provider, evaluationJobs: null }); await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { app, dataDir };
}
const attachment = { path: 'inputs/uploads/source.md', content: 'Trusted reference text', sha256: sha('Trusted reference text') };
const dataset = [{ id: 'external-l1', prompt: 'Write from the attached source', attachments: [attachment],
  l1Assertions: { expectedStatus: 'completed', mustInclude: ['Trusted reference text'] } }];

test('a wall-clock correction during generation cannot make trace durations negative',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'eval-clock-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const catalogue=await pack(root,['deliver']);
  const clock=Date.now;
  let shift=0;
  t.mock.method(Date,'now',()=>clock()-shift);
  const url=await serve(t,payload=>{
    shift=5000;
    return {text:'# Output\\n'+payload.attachments[0].content,tools:[],usage};
  });
  const {app}=await appFor(t,createExternalAdapter({url,catalogue}));
  const result=await runEvaluation({baseUrl:app.baseUrl,dataset,mode:'pack'});
  const trial=result.results[0].trials[0];
  assert.equal(result.passed,1,trial.failureCode);
  assert.ok(trial.wallElapsedMs>=0&&trial.stepElapsedMs.length===1&&trial.stepElapsedMs[0]>=0);
});

test('external timeout accepts bounded decimal milliseconds and rejects coercion and overflow', () => {
  assert.equal(resolveExternalAgentTimeoutMs('1000'), 1000);
  assert.equal(resolveExternalAgentTimeoutMs(' 1500000 '), MAX_EXTERNAL_AGENT_TIMEOUT_MS);
  assert.equal(resolveExternalAgentTimeoutMs(285000), 285000);
  for (const value of ['999', '1500001', '1e6', '1.5', '', '  ', '-1', 'Infinity', null, 1_500_001]) {
    assert.throws(() => resolveExternalAgentTimeoutMs(value), TypeError, String(value));
  }
});

test('webhook adapter runs a one-step pack with bounded input, L1 evidence and unchanged input hash', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-')); t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['deliver']);
  const received = [];
  const url = await serve(t, (payload) => { received.push(payload); return { text: `# Answer\n${payload.attachments[0].content}`, tools: [], usage, telemetry: { requests: 1 } }; });
  const { app } = await appFor(t, createExternalAdapter({ url, catalogue }));
  const report = await runEvaluation({ baseUrl: app.baseUrl, dataset, mode: 'pack', repeat: 1 });
  assert.equal(report.passed, 1, JSON.stringify(report.results));
  assert.equal(received.length, 1); assert.equal(received[0].step, 'deliver');
  assert.equal(received[0].attachments[0].sha256, attachment.sha256);
  assert.equal(received[0].agent.hash, catalogue.variants[catalogue.stable].hash);
  assert.equal(report.results[0].trials[0].usage.source, 'external-agent');
});

test('frozen chat trials send the original turns to the webhook and keep opposite constraints isolated',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'eval-chat-pack-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const catalogue=await pack(root,['deliver']);
  const received=[];
  const url=await serve(t,payload=>{
    received.push(payload);
    return {text:'# Answer\n'+payload.history?.[0]?.content,tools:[]};
  });
  const {app}=await appFor(t,createExternalAdapter({url,catalogue}));
  const {token}=await login(app.baseUrl,'admin');
  const post=(path,body,status=200)=>request(app.baseUrl,path,{token,body,method:'POST',status});
  const get=path=>request(app.baseUrl,path,{token});
  const base='/api/v1/datasets/'+(await post('/api/v1/datasets',{name:'history'})).id;
  const prompt='Should I include it?';
  const byKey=new Map();
  for(const answer of ['include','omit']) {
    const messages=[{role:'user',content:answer},{role:'assistant',content:'Which detail?'},{role:'user',content:prompt}];
    byKey.set(answer,messages);
    await post('/api/v1/traces',{traceId:answer,spanId:'root',input:{messages},output:[{role:'assistant',content:'wrong'}]});
    await post(base+'/items/from-trace',{itemKey:answer,traceId:answer,assertions:{expectedReplies:['# Answer\n'+answer]}});
  }
  const {id:threadId}=await post('/sessions',{},201);
  await post('/messages',{threadId,clientMessageId:'ordinary',text:prompt,history:byKey.get('omit').slice(0,2)},403);
  const {id:versionId}=await post(base+'/versions',{});
  let run=await post('/api/v1/experiments',{action:'run',versionId,repeat:2});
  const deadline=Date.now()+15000;
  while(run.status==='running'&&Date.now()<deadline) {
    await tick(25);
    run=await get('/api/v1/experiments/'+run.id);
  }
  assert.equal(run.status,'completed',JSON.stringify(run.summary));
  assert.equal(received.length,4);
  assert.equal(new Set(received.map(r=>r.ownerId)).size,4);
  for(const [id,messages] of byKey) {
    const matching=received.filter(r=>r.history?.[0]?.content===id);
    assert.equal(matching.length,2);
    for(const payload of matching) {
      assert.deepEqual(payload.history,messages.slice(0,-1));
      assert.equal(payload.prompt,prompt);
      assert.doesNotMatch(JSON.stringify(payload),/wrong|expectedReplies/);
    }
    const row=run.items.find(item=>item.id===id);
    assert.equal(row.inputHash,digest({messages}));
    const trace=await get('/api/v1/traces/'+row.traceId);
    assert.equal(trace.output,'# Answer\n'+id);
    assert.deepEqual(trace.input,{messages});
  }
  assert.equal(run.summary.passed,4);
  assert.equal(run.summary.cost,null);
  assert.equal(run.config.admission,'diagnostic_only');
});

test('a complete chat attachment reaches the adapter intact and unsupported revision steps are rejected before dispatch',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'eval-chat-files-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const catalogue=await pack(root,['deliver']);
  const received=[];
  const url=await serve(t,payload=>{
    received.push(payload);
    return {text:'# Answer\n'+payload.attachments[0]?.content,tools:[]};
  });
  const {app}=await appFor(t,createExternalAdapter({url,catalogue}));
  const {token}=await login(app.baseUrl,'admin');
  const api=(path,body,status=200)=>request(app.baseUrl,'/api/v1'+path,{token,body,method:body?'POST':'GET',status});
  const messages=[{role:'user',content:'Only quote the source'},{role:'assistant',content:'Which file?'},
    {role:'user',content:'See the attachment'}];
  const input={messages,attachments:[attachment]};
  const assertions={mustInclude:[attachment.content]};
  for (const extra of [{revision:'change the answer'},{revisions:['change the answer']}]) {
    const path='/datasets/'+(await api('/datasets',{name:'no confirmation step'})).id;
    await api(path+'/items',{input:{...input,...extra},assertions});
    const {id:versionId}=await api(path+'/versions',{});
    assert.equal((await api('/experiments',{action:'run',versionId},400)).code,'INPUT_NOT_REPLAYABLE');
  }
  assert.equal((await api('/experiments')).total,0);
  assert.equal(received.length,0);
  await api('/traces',{traceId:'chat-with-file',spanId:'root',input,output:[{role:'assistant',content:'wrong'}]});
  const base='/datasets/'+(await api('/datasets',{name:'with attachment'})).id;
  const item=await api(base+'/items/from-trace',{traceId:'chat-with-file',assertions});
  assert.deepEqual(item.input,input);
  assert.equal(item.replayable,true);
  const {id:versionId}=await api(base+'/versions',{});
  let run=await api('/experiments',{action:'run',versionId});
  const deadline=Date.now()+15000;
  while(run.status==='running'&&Date.now()<deadline) {
    await tick(25);
    run=await api('/experiments/'+run.id);
  }
  assert.equal(run.status,'completed',JSON.stringify(run.summary));
  assert.equal(run.summary.passed,1);
  assert.equal(run.summary.validSamples,1);
  assert.equal(received.length,1);
  assert.deepEqual(received[0].history,messages.slice(0,-1));
  assert.deepEqual(received[0].attachments,[attachment]);
  assert.equal(run.items[0].inputHash,digest(input));
});

test('external adapter preserves only explicit replay-fixture usage provenance', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-')); t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['deliver']);
  const url = await serve(t, payload => ({ text: '# Answer\nEvidence', tools: [], usage: { ...usage, source: payload.prompt === 'replay' ? 'replay-fixture' : 'live-model' } }));
  const adapter = createExternalAdapter({ url, catalogue });
  t.after(() => adapter.close());
  const replay = await adapter.generate({ prompt: 'replay', step: 'deliver', attachments: [] });
  const live = await adapter.generate({ prompt: 'live', step: 'deliver', attachments: [] });
  assert.equal(replay.usage.source, 'replay-fixture');
  assert.equal(live.usage.source, 'external-agent');
});

test('CLI adapter runs a two-step pack and verifies source bytes after each step', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-')); t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['outline', 'final']);
  const childFile = path.join(root, 'external-child.mjs');
  await writeFile(childFile, `let input=''; for await (const chunk of process.stdin) input += chunk; const p=JSON.parse(input); process.stdout.write(JSON.stringify({text:'# '+p.step+'\\n'+p.attachments[0].content,tools:[],usage:${JSON.stringify(usage)}})+'\\n');`);
  const { app } = await appFor(t, createExternalAdapter({ command: `${process.execPath} ${childFile}`, catalogue }));
  const report = await runEvaluation({ baseUrl: app.baseUrl, dataset, mode: 'pack', repeat: 1 });
  assert.equal(report.passed, 1, JSON.stringify(report.results));
  assert.equal(report.results[0].trials[0].stepElapsedMs.length, 2);
  assert.match(report.results[0].trials[0].output, /Trusted reference text/);
});

test('external L1 remains valid when an agent omits optional usage', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-')); t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['deliver']);
  const url = await serve(t, (payload) => ({ text: `# Answer\n${payload.attachments[0].content}` }));
  const { app } = await appFor(t, createExternalAdapter({ url, catalogue }));
  const report = await runEvaluation({ baseUrl: app.baseUrl, dataset, mode: 'pack' });
  assert.equal(report.passed, 1, JSON.stringify(report.results));
  assert.equal(report.missingCostTrials, 1);
  assert.equal(report.totalCost, null);
});

test('CLI transport stops a stalled agent at its timeout', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-')); t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['deliver']);
  const childFile = path.join(root, 'stalled-child.mjs');
  await writeFile(childFile, 'setInterval(() => {}, 1000);');
  const previous = process.env.EXTERNAL_AGENT_TIMEOUT_MS;
  process.env.EXTERNAL_AGENT_TIMEOUT_MS = '1000';
  t.after(() => {
    if (previous === undefined) delete process.env.EXTERNAL_AGENT_TIMEOUT_MS;
    else process.env.EXTERNAL_AGENT_TIMEOUT_MS = previous;
  });
  const adapter = createExternalAdapter({ command: `${process.execPath} ${childFile}`, catalogue });
  t.after(() => adapter.close());
  await assert.rejects(adapter.generate({ prompt: 'Write an answer', step: 'deliver', revision: '', attachments: [],
    ownerId: 'owner', threadId: 'thread', taskId: 'task' }), { code: 'EXTERNAL_AGENT_TIMEOUT' });
});

test('external adapter rejects a changed read-only input before accepting an artifact', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-')); t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['deliver']);
  let dataDir;
  const url = await serve(t, async (payload) => {
    const source = path.join(dataDir, 'workspaces', payload.ownerId, attachment.path);
    await rm(source);
    await writeFile(source, 'Tampered reference text');
    return { text: '# Bad output\nTrusted reference text', tools: [], usage };
  });
  const instance = await appFor(t, createExternalAdapter({ url, catalogue })); dataDir = instance.dataDir;
  const report = await runEvaluation({ baseUrl: instance.app.baseUrl, dataset, mode: 'pack' });
  assert.equal(report.passed, 0);
  assert.equal(report.results[0].trials[0].failureCode, 'EVAL_READONLY_BREACH');
});
