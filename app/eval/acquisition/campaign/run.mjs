import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { p0Destination, publishCampaign } from './p0.mjs';
import { selectModel } from '../models.mjs';
import { CampaignLedger, digest } from './ledger.mjs';
import { createPopulation } from './population.mjs';
import { startSimulatedPlatforms, createPlatformClient } from './platform.mjs';
import { collectPlatforms } from './collector.mjs';
import { executeCampaign, evaluateCampaign } from './engine.mjs';
import { renderCampaignReport } from './report.mjs';
import { startLocalDependencies, startLocalTarget } from '../local-runtime.mjs';
import { createRedactor } from '../../../observability/redaction.mjs';

function snapshotSources(out, packageRoot, packageFiles) {
  const root=fileURLToPath(new URL('../',import.meta.url)), target=path.join(out,'execution-snapshot'), entries=[];
  const sources=['campaign/terminal.mjs','campaign/p0.mjs','models.mjs','campaign/ledger.mjs','campaign/population.mjs','campaign/platform.mjs','campaign/collector.mjs','campaign/engine.mjs','campaign/report.mjs','campaign/run.mjs','run.mjs','harness-client.mjs','local-runtime.mjs','opencode-go.mjs','oracle.mjs','business.json'];
  for(const [from,to] of [...sources.map(file=>[path.join(root,file),file]),...packageFiles.map(file=>[path.join(packageRoot,file),`subject/${file}`])]){
    const content=readFileSync(from), file=path.join(target,to);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,content,{flag:'wx',mode:0o600});entries.push({path:to,sha256:digest(content.toString())});
  }
  const manifest={capturedAt:new Date().toISOString(),files:entries};writeFileSync(path.join(target,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
  return {manifest:'execution-snapshot/manifest.json',sha256:digest(JSON.stringify(manifest))};
}

export async function main(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--harness-root', '--agent-package', '--output', '--seed', '--model', '--p0-url'].includes(args[i]) || !args[i+1]) throw new Error('CAMPAIGN_ARGUMENT_INVALID');
    options[args[i].slice(2)] = args[i+1];
  }
  if (!options['harness-root']) throw new Error('CAMPAIGN_HARNESS_REQUIRED');
  const p0Url = options['p0-url'], token = process.env.EVAL_P0_TOKEN;
  if (p0Url) p0Destination(p0Url,token);
  // Do not propagate the admin token to the harness, PostgreSQL or Redis.
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) delete process.env.EVAL_P0_TOKEN;
  const runId = `campaign-${new Date().toISOString().replaceAll(/[:.]/g,'-')}-${randomUUID().slice(0,8)}`;
  const out = path.resolve(options.output || path.join('artifacts/acquisition',runId));
  mkdirSync(path.dirname(out),{recursive:true}); mkdirSync(out);
  const seed = options.seed || 'course-acquisition-20261204', population = createPopulation(seed), campaign = JSON.parse(readFileSync(new URL('../business.json',import.meta.url)));
  const key = JSON.parse(readFileSync(path.join(homedir(),'.local/share/opencode/auth.json')))['opencode-go']?.key;
  if (typeof key !== 'string' || key.length < 32) throw new Error('CAMPAIGN_MODEL_CONFIG_REQUIRED');
  const model = await selectModel(options.model,key);
  const redact = createRedactor({secrets:[key,token].filter(Boolean)}), targets=[], ledger = new CampaignLedger(path.join(out,'ledger.sqlite'),{runId,slots:4});
  chmodSync(path.join(out,'ledger.sqlite'),0o600);
  const packageRoot=path.resolve(options['agent-package'] || fileURLToPath(new URL('../subject',import.meta.url)));
  const files=['agent.json','role.md','skills/task-guide/SKILL.md','skills/task-guide/references/business.md','skills/task-guide/references/platform-sandbox.md','workflows/README.md'];
  const report={runId,seed,status:'running',source:'real-native-codex-with-independent-simulated-platform-users',startedAt:new Date().toISOString(),
    subject:{version:JSON.parse(readFileSync(path.join(packageRoot,'agent.json'))).agent.version,files:files.map(file=>({path:file,sha256:digest(readFileSync(path.join(packageRoot,file)).toString())}))},
    populationVersion:population.version,populationSha256:digest(population),businessSha256:digest(campaign),
    targets:[],collection:[],turns:[],cases:[],journeys:[],events:[],sources:{},releaseDecision:'not-evaluated',human_annotation:null,
    limits:{concurrentOperators:4,maxTurnsPerLead:8,maxTotalTurns:48,virtualDays:28},modelRequests:0};
  report.executionSnapshot=snapshotSources(out,packageRoot,files);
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
    ledger.event('run.created',null,'2026-12-04T09:00:00+08:00',{runId,seed,populationVersion:population.version,provenance:'synthetic-platform-and-customer-policies'});
    world=await startSimulatedPlatforms({population,ledger,campaign});
    report.collection=await collectPlatforms({baseUrl:world.baseUrl,ledger,now:world.now()});
    const before={leads:ledger.leads().length,sources:ledger.db.prepare('SELECT count(*) AS n FROM sources').get().n,jobs:ledger.jobs().length};
    const replay=await collectPlatforms({baseUrl:world.baseUrl,ledger,now:world.now(),replay:true});
    const after={leads:ledger.leads().length,sources:ledger.db.prepare('SELECT count(*) AS n FROM sources').get().n,jobs:ledger.jobs().length};
    report.collectionReplay={pages:replay,before,after,idempotent:digest(before)===digest(after)};save();
    dependencies=await startLocalDependencies();
    // 初始化互不共享账号/工作区的四个操作者；每客户始终固定在同一个槽位与会话。
    for(let slot=0;slot<4;slot++){const target=await startLocalTarget({harnessRoot:path.resolve(options['harness-root']),agentPackageRoot:packageRoot,dependencies,apiKey:key,model,label:`campaign-operator-${slot}`});targets.push(target);report.targets.push(target.metadata);}
    report.execution=await executeCampaign({ledger,world,client:createPlatformClient(world),campaign,targets,onProgress:value=>{save();console.log(JSON.stringify(value));}});
    report.status='completed';
  }catch(error){report.status='interrupted';report.error={code:/^[A-Z0-9_]+$/.test(error.code||'')?error.code:'CAMPAIGN_RUNTIME_FAILED'};process.exitCode=1;}
  finally{
    report.modelRequests=targets.reduce((n,target)=>n+target.modelRequestCount(),0);report.completedAt=new Date().toISOString();save();
    writeFileSync(path.join(out,'population-oracle.json'),JSON.stringify(population,null,2)+'\n',{mode:0o600});
    writeFileSync(path.join(out,'human-review.json'),JSON.stringify({runId,source:'actual-agent-on-simulated-platform-users',human_annotation:null,
      people:report.evaluation?.people.map(person=>({leadId:person.leadId,checks:person.checks,human_annotation:null,raw_comment:null}))||[]},null,2)+'\n',{mode:0o600});
    for(const target of targets)await target.close();await dependencies?.close();await world?.close();ledger.close();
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
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('CAMPAIGN_CONFIGURATION_FAILED');process.exitCode=1;});
