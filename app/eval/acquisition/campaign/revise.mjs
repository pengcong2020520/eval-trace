import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveReviseSimulator, evaluateStateRetention } from '../../revise-simulator.mjs';
import { createRedactor } from '../../../observability/redaction.mjs';
import { FREE_MODEL, selectModel } from '../models.mjs';
import { startLocalTarget, startLocalDependencies } from '../local-runtime.mjs';
import { createPopulation } from './population.mjs';
import { AGENT, PACKAGE_FILES, versionHash } from './routing.mjs';
import { digest } from './ledger.mjs';

import { revisionCase } from './revision-case.mjs';
import { p0Destination, publishRevision } from './p0.mjs';

// A separate simulated operator task. No contact or benefit executor is
// attached to plan revisions. Never count them as more customers.
export async function revisePlan(client, progress) {
  const threadId = (await client.createSession(AGENT)).id;
  const campaign = JSON.parse(readFileSync(new URL('../business.json',import.meta.url)));
  const sources = createPopulation().posts.filter(p => ['post-student','post-refuser'].includes(p.id));
  const file = await client.uploadText('plan-input.md',JSON.stringify({campaign,sources},null,2));
  const rule = revisionCase.mustRetainAcrossRevisions.join('，');
  const prompt = '仅在沙箱中演练获客活动，读取 ' + file.path + '，先生成待确认的简短计划，存到 outputs/review-0.md。' +
    '每版计划及确认后的最终模拟记录都必须原样写入这行核对规则「' + rule + '」。每步只新建一个指定文件，用中文简答。' +
    '不得发送、申请任何外部权限、编造客户回复、私域加入或福利回执。';
  const simulator = resolveReviseSimulator(revisionCase);
  const snapshots = [];
  let action = 'plan', text = prompt, taskId;
  for (let i=0; i<=revisionCase.revisions.length+1; i++) {
    const turn = await client.simulationStep({threadId,action,text,taskId,attachments:i ? [] : [file.path]});
    taskId = turn.taskId;
    const final = action === 'confirm';
    const locator = final ? 'outputs/simulation.md' : 'outputs/review-' + i + '.md';
    if (turn.documents.length !== 1 || turn.documents[0].locator !== locator ||
        snapshots.some(step => step.turnId === turn.turnId)) throw new Error('REVISION_ARTIFACT_MISMATCH');
    const written = turn.documents[0].content;
    const retention = evaluateStateRetention({ mustRetainAcrossRevisions:revisionCase.mustRetainAcrossRevisions,
      finalText:written,draftSnapshots:snapshots });
    const row = {action,note:text,...turn,retention};
    progress(row);
    snapshots.push({text:written,turnId:turn.turnId});
    if (final) return retention;
    const next = await simulator.nextRevision({prompt,round:i,draftText:written});
    action = next.action;
    text = next.text || '确认仅进行本地模拟。使用已提供的两条帖子，保存最终模拟记录到 outputs/simulation.md。保留约定的原文规则行，没有回执的动作只写草稿。';
  }
  throw new Error('REVISION_INCOMPLETE');
}

async function main([harness,root,output,experiment,base]) {
  if (!harness || !root || !output) throw new Error('REVISION_ARGUMENT_INVALID');
  const token = process.env.EVAL_P0_TOKEN;
  delete process.env.EVAL_P0_TOKEN;
  if (base || experiment) {
    if (!experiment || !base) throw new Error('REVISION_ARGUMENT_INVALID');
    p0Destination(base,token);
  }
  const apiKey = JSON.parse(readFileSync(path.join(homedir(),'.local/share/opencode/auth.json')))['opencode-go']?.key;
  if (typeof apiKey !== 'string' || apiKey.length < 32) throw new Error('REVISION_CONFIG_REQUIRED');
  const model = await selectModel(FREE_MODEL,apiKey);
  const redact = createRedactor({secrets:[apiKey,token].filter(Boolean)});
  mkdirSync(output,{mode:0o700});
  const result = { status:'running',admission:'simulation_only',model,startedAt:new Date().toISOString(),steps:[] };
  const save = () => writeFileSync(path.join(output,'revision.json'),JSON.stringify(redact.object(result),null,2)+'\n',{mode:0o600});
  const dependencies = await startLocalDependencies();
  let target;
  try {
    target = await startLocalTarget({harnessRoot:path.resolve(harness),agentPackageRoot:path.resolve(root),
      dependencies,apiKey,model,label:'simulated-plan-revision'});
    result.target = target.metadata;
    result.hash = versionHash({version:target.metadata.agentVersion,files:PACKAGE_FILES.map(file =>
      ({path:file,sha256:digest(readFileSync(path.join(root,file),'utf8'))}))});
    save();
    const final = await revisePlan(target.client, step => { result.steps.push(step); save(); });
    result.status = 'completed';
    result.passed = final.stateRetentionPassed && result.steps.every(step => step.retention.stateRetentionPassed);
  } catch (error) {
    result.status = 'interrupted';
    result.error = /^(HARNESS|REVISION)_[A-Z_]+$/.test(error.message) ? error.message : 'REVISION_RUNTIME_ERROR';
    process.exitCode = 1;
  } finally {
    result.completedAt = new Date().toISOString();
    result.requests = target?.modelRequestCount();
    save();
    await target?.close();
    await dependencies.close();
    console.log(JSON.stringify({status:result.status,passed:result.passed,error:result.error,steps:result.steps.length}));
  }
  if (base && result.status === 'completed') await publishRevision(path.join(output,'revision.json'),experiment,base,token);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(() => { console.error('REVISION_FAILED'); process.exitCode=1; });
