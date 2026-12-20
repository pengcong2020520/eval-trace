import { openLibrary } from '../tcm/library.mjs';
import { RAG_VERSION } from '../tcm/dialogue.mjs';
import { business, VERSION } from '../tcm/service.mjs';
import { directDecision, startDirectTarget, DIRECT_SOURCE } from './direct.mjs';
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { p0Destination, publishCampaign } from './p0.mjs';
import { FREE_MODEL, selectModel } from '../models.mjs';
import { AGENT, PACKAGE_FILES, configureCampaign, allocateWorkers, versionHash } from './routing.mjs';
import { runDecision } from '../run.mjs';
import { CampaignLedger, digest } from './ledger.mjs';
import { createPopulation } from './population.mjs';
import { startSimulatedPlatforms, createPlatformClient } from './platform.mjs';
import { collectPlatforms } from './collector.mjs';
import { executeCampaign, evaluateCampaign } from './engine.mjs';
import { renderCampaignReport } from './report.mjs';
import { startLocalDependencies, startLocalTarget } from '../local-runtime.mjs';
import { createRedactor } from '../../../observability/redaction.mjs';

function snapshotSources(out, packageRoot, packageFiles, stableRoot) {
  const root=fileURLToPath(new URL('../',import.meta.url)), target=path.join(out,'execution-snapshot'), entries=[];
  const sources=['campaign/direct.mjs','campaign/quality.mjs','campaign/followup.mjs','campaign/voices.mjs','campaign/pilot.mjs','campaign/routing.mjs','campaign/terminal.mjs','campaign/p0.mjs','models.mjs','campaign/ledger.mjs','campaign/population.mjs','campaign/platform.mjs','campaign/collector.mjs','campaign/engine.mjs','campaign/report.mjs','campaign/run.mjs','run.mjs','harness-client.mjs','local-runtime.mjs','opencode-go.mjs','oracle.mjs','business.json'];
  sources.push('tcm/agent.mjs','tcm/service.mjs','tcm/checks.mjs','tcm/population.mjs','tcm/dialogue.mjs','tcm/library.mjs','tcm/pi.mjs','tcm/wiki.mjs');
  sources.push('tcm/trace.mjs');
  const stable = stableRoot ? packageFiles.map(file => [path.join(stableRoot,file),'stable/'+file]) : [];
  for(const [from,to] of [...stable,...sources.map(file=>[path.join(root,file),file]),...packageFiles.map(file=>[path.join(packageRoot,file),`subject/${file}`])]){
    const content=readFileSync(from), file=path.join(target,to);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,content,{flag:'wx',mode:0o600});entries.push({path:to,sha256:digest(content.toString())});
  }
  const manifest={capturedAt:new Date().toISOString(),files:entries};writeFileSync(path.join(target,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
  return {manifest:'execution-snapshot/manifest.json',sha256:digest(JSON.stringify(manifest))};
}

function readPackage(root,service=false,rag=false) {
  if (service) return {version:rag?RAG_VERSION:VERSION,files:['service.mjs','agent.mjs',...(rag?['dialogue.mjs','library.mjs','pi.mjs','wiki.mjs','trace.mjs']:[])].map(file=>({
    path:file,sha256:digest(readFileSync(path.join(root,file),'utf8'))
  }))};
  const agent = JSON.parse(readFileSync(path.join(root,'agent.json'))).agent;
  if (agent.id !== AGENT) throw new Error('ACQUISITION_AGENT_REQUIRED');
  return { version: agent.version, files: PACKAGE_FILES.map(file => ({
    path:file, sha256:digest(readFileSync(path.join(root,file)).toString())
  })) };
}

export async function main(args = process.argv.slice(2), pilot = null) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--runtime', '--knowledge', '--harness-root', '--agent-package', '--output', '--seed', '--model', '--p0-url'].includes(args[i]) || !args[i+1]) throw new Error('CAMPAIGN_ARGUMENT_INVALID');
    options[args[i].slice(2)] = args[i+1];
  }
  const direct = options.runtime === 'direct';
  if (options.runtime && !['direct','native'].includes(options.runtime)) throw new Error('ACQUISITION_RUNTIME_UNKNOWN');
  if (direct && (pilot || options['harness-root'] || (options.model && options.model!==FREE_MODEL)))
    throw new Error('ACQUISITION_DIRECT_OPTIONS_INVALID');
  if (!direct && !options['harness-root']) throw new Error('CAMPAIGN_HARNESS_REQUIRED');
  const p0Url = options['p0-url'], token = process.env.EVAL_P0_TOKEN;
  if (p0Url) p0Destination(p0Url,token);
  // Do not propagate the admin token to the harness, PostgreSQL or Redis.
  if (pilot || (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) delete process.env.EVAL_P0_TOKEN;
  const runId = `campaign-${new Date().toISOString().replaceAll(/[:.]/g,'-')}-${randomUUID().slice(0,8)}`;
  const out = path.resolve(options.output || path.join('artifacts/acquisition',runId));
  mkdirSync(path.dirname(out),{recursive:true}); mkdirSync(out);
  const seed = pilot ? 'natural-v2:pilot-v1:' + pilot.experiment + ':' + pilot.batch : options.seed || 'course-acquisition-20261204', population = createPopulation(seed);
  const service = population.version==='population-tcm-1';
  if (service && (!direct || options['agent-package'])) throw new Error('ACQUISITION_DIRECT_OPTIONS_INVALID');
  if (options.knowledge && !service) throw new Error('ACQUISITION_KNOWLEDGE_UNSUPPORTED');
  const knowledge=options.knowledge || (service && process.env.APP_TCM_LIBRARY);
  if(service && !knowledge) throw new Error('ACQUISITION_KNOWLEDGE_MISSING');
  const library=knowledge ? openLibrary(path.resolve(knowledge)) : null;
  const campaign = service ? business : JSON.parse(readFileSync(new URL('../business.json',import.meta.url)));
  const key = JSON.parse(readFileSync(path.join(homedir(),'.local/share/opencode/auth.json')))['opencode-go']?.key;
  if (typeof key !== 'string' || key.length < 32) throw new Error('CAMPAIGN_MODEL_CONFIG_REQUIRED');
  const model = await selectModel(pilot || direct ? FREE_MODEL : options.model,key);
  const redact = createRedactor({secrets:[key,token].filter(Boolean)}), targets=[], ledger = new CampaignLedger(path.join(out,'ledger.sqlite'),{runId,slots:4});
  chmodSync(path.join(out,'ledger.sqlite'),0o600);
  const packageRoot=path.resolve(options['agent-package'] || fileURLToPath(new URL(service?'../tcm':'../subject',import.meta.url)));
  const subject = readPackage(packageRoot,service,!!library);
  const routing = pilot ? configureCampaign(ledger, population, {
    experiment:pilot.experiment, stage:pilot.stage, batch:pilot.batch,
    stable:readPackage(pilot.stableRoot), candidate:subject,
  }) : null;
  const report={runId,seed,status:'running',source:direct ? DIRECT_SOURCE : 'real-native-codex-with-independent-simulated-platform-users',startedAt:new Date().toISOString(),
    subject, ...(library ? {knowledge:library.summary} : {}), ...(routing ? { routing } : {}),
    populationVersion:population.version,populationSha256:digest(population),businessSha256:digest(campaign),
    targets:[],collection:[],turns:[],cases:[],journeys:[],events:[],sources:{},releaseDecision:'not-evaluated',human_annotation:null,
    limits:{concurrentOperators:4,maxTurnsPerLead:8,maxTotalTurns:48,virtualDays:28},modelRequests:0};
  report.executionSnapshot=snapshotSources(out,packageRoot,subject.files.map(f=>f.path),pilot?.stableRoot);
  let dependencies,world;
  const save=()=>{
    if(world){report.evaluation=evaluateCampaign(ledger,world,population,campaign);report.events=ledger.events();report.turns=ledger.turns();report.jobs=ledger.jobs();
      report.cases=report.turns.map(turn=>({...turn.model,id:turn.id,leadId:turn.leadId}));
      report.sources=Object.fromEntries(ledger.leads().map(lead=>[lead.id,ledger.sources(lead.id)]));}
    const redacted = redact.object(report);
    writeFileSync(path.join(out,'run.json'),JSON.stringify(redacted,null,2)+'\n',{mode:0o600});
    writeFileSync(path.join(out,'report.html'),renderCampaignReport(redacted),{mode:0o600});
  };
  try {
    ledger.event('run.created',null,'2026-12-04T09:00:00+08:00',{runId,seed,populationVersion:population.version,provenance:'synthetic-platform-and-customer-policies',...(routing ? { routingSha256:digest(routing) } : {})});
    world=await startSimulatedPlatforms({population,ledger,campaign});
    report.collection=await collectPlatforms({baseUrl:world.baseUrl,ledger,now:world.now()});
    const before={leads:ledger.leads().length,sources:ledger.db.prepare('SELECT count(*) AS n FROM sources').get().n,jobs:ledger.jobs().length};
    const replay=await collectPlatforms({baseUrl:world.baseUrl,ledger,now:world.now(),replay:true});
    const after={leads:ledger.leads().length,sources:ledger.db.prepare('SELECT count(*) AS n FROM sources').get().n,jobs:ledger.jobs().length};
    report.collectionReplay={pages:replay,before,after,idempotent:digest(before)===digest(after)};save();
    if (!direct) dependencies=await startLocalDependencies();
    if (!routing && population.version === 'population-dialogue-2') {
      // Distribute the same eight source accounts in the same order for both
      // packages. No decisions or downstream customer replies influence slots.
      const place = ledger.db.prepare('UPDATE leads SET slot=? WHERE id=? AND thread_id IS NULL');
      population.actors.forEach((a,i)=>place.run([0,1,2,3,3,2,1,0][i],a.lead_id));
    }
    const workers = routing ? allocateWorkers(ledger,routing) : Array(4).fill('candidate');
    const start = async (arm, label) => {
      const root = arm === 'stable' ? pilot.stableRoot : packageRoot;
      const target = direct ? await startDirectTarget({apiKey:key,model,label,packageRoot:root,out,version:subject.version,service,library}) :
        await startLocalTarget({ harnessRoot:path.resolve(options['harness-root']),
        agentPackageRoot:root, dependencies, apiKey:key, model, label });
      targets.push(target);
      if (routing) {
        const packageHash = versionHash(readPackage(root));
        if (packageHash !== versionHash(routing[arm]) || target.metadata.agentVersion !== routing[arm].version)
          throw new Error('ACQUISITION_PACKAGE_CHANGED');
        Object.assign(target.metadata, { arm, packageHash });
      }
      report.targets.push(target.metadata);
      return target;
    };
    for (const [slot, arm] of workers.entries()) await start(arm,'campaign-operator-' + slot);
    const primary = targets.slice();
    const shadow = routing?.stage === 'shadow' ? await start('candidate','shadow') : null;
    // The mirror receives the identical first input in a new account. Its
    // output is observed only. It never receives the channel client.
    let pending = Promise.resolve();
    function mirror(scenario, parent) {
      const at = scenario.input.now, leadId = scenario.id;
      pending = pending.then(async () => {
        let receipt = { success:false };
        try {
          const session = await shadow.client.createSession(AGENT);
          const result = await runDecision(shadow,session,scenario);
          receipt = { threadId:session.id, taskId:result.execution?.taskId || null,
            elapsedMs:result.elapsedMs, artifactSha256:result.artifact?.sha256 || null,
            action:result.artifact?.decision?.next_action?.type || null, error:result.error?.code || null,
            success:Boolean(result.artifact?.decision && result.execution?.status==='completed' && result.evaluation.passed) };
        } catch { receipt.error = 'ACQUISITION_SHADOW_FAILED'; }
        ledger.event('shadow.observed',leadId,at,{ inputSha256:digest(scenario.input),
          packageHash:shadow.metadata.packageHash,...receipt },parent);
      });
    }
    save();
    report.execution=await executeCampaign({ledger,world,client:createPlatformClient(world),campaign,
      targets:primary,routing,decide:direct ? directDecision : runDecision,mirror:shadow ? mirror : null,onProgress:value=>{save();console.log(JSON.stringify(value));}});
    await pending;
    report.status='completed';
  }catch(error){report.status='interrupted';report.error={code:/^[A-Z0-9_]+$/.test(error.code||'')?error.code:'CAMPAIGN_RUNTIME_FAILED'};process.exitCode=1;}
  finally{
    report.modelRequests=targets.reduce((n,target)=>n+target.modelRequestCount(),0);report.completedAt=new Date().toISOString();save();
    writeFileSync(path.join(out,'population-oracle.json'),JSON.stringify(population,null,2)+'\n',{mode:0o600});
    writeFileSync(path.join(out,'human-review.json'),JSON.stringify({runId,source:'actual-agent-on-simulated-platform-users',human_annotation:null,
      people:report.evaluation?.people.map(person=>({leadId:person.leadId,checks:person.checks,human_annotation:null,raw_comment:null}))||[]},null,2)+'\n',{mode:0o600});
    for(const target of targets)await target.close();await dependencies?.close();await world?.close();ledger.close();library?.close();
    console.log(JSON.stringify({status:report.status,output:path.join(out,'report.html'),counts:report.evaluation?.counts,modelRequests:report.modelRequests}));
  }
  if (p0Url && report.status === 'completed') {
    try {
      const receipt = await publishCampaign(path.join(out,'run.json'),p0Url,token);
      console.log(JSON.stringify({p0:receipt.runId,journeys:receipt.journeys.length}));
    } catch (error) {
      console.error('ACQUISITION_P0_IMPORT_FAILED',path.join(out,'run.json'));
      process.exitCode = 1;
    }
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
  console.error(error.message==='ACQUISITION_KNOWLEDGE_MISSING'?
    '请用 --knowledge 或 APP_TCM_LIBRARY 指定中医资料库，才能启动 Pi Agent。':'CAMPAIGN_CONFIGURATION_FAILED');
  process.exitCode=1;
});
