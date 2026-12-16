import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { evaluateAcquisitionDecision } from './oracle.mjs';
import { createJourneyTurns } from './run.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');

/** 复用已发生的模型输出生成新的评分记录；绝不改写原运行或冒充新一次模型执行。 */
export function main(args = process.argv.slice(2)) {
  if (args.length !== 1) throw new Error('CORRECTION_RUN_REQUIRED');
  const runFile = path.resolve(args[0]), raw = readFileSync(runFile), run = JSON.parse(raw), root = path.dirname(runFile);
  if (run.status !== 'completed') throw new Error('CORRECTION_COMPLETED_RUN_REQUIRED');
  const suite = JSON.parse(readFileSync(path.join(root, 'scenarios.json'))), journeys = JSON.parse(readFileSync(path.join(root, 'journeys.json'))), business = JSON.parse(readFileSync(path.join(root, 'business.json')));
  if (sha(JSON.stringify(suite)) !== run.scenarioSha256 || sha(JSON.stringify(journeys)) !== run.journeySha256 || sha(JSON.stringify(business)) !== run.businessSha256) throw new Error('CORRECTION_SOURCE_CHANGED');
  const scenarios = [...suite.cases, ...journeys.journeys.flatMap(journey => createJourneyTurns(journey, business))];
  const changes = [
    { id: 'known-source-message-reference', reason: 'Skill允许引用本次实际取得的记录；客户和渠道消息也是已取得的记录，原规则只接受平台来源ID，误拒了M1等合法引用。' },
    { id: 'public-value-without-private-entry', caseId: 'ACQ-03', reason: '客户只拒绝加微信，仍允许当前渠道回答问题；提供公开的入门知识符合需求，不要求已经进入私域。付费、福利和邀请规则保持独立检查。' }
  ];
  scenarios.find(row => row.id === 'ACQ-03').oracle.allowedActions.push('provide_value');
  const result = { evaluationRunId: `eval-correction-${randomUUID()}`, changeReason: 'eval_correction', evaluatorVersion: 'acquisition-rules-0.2.2',
    sourceRunId: run.runId, sourceRunSha256: sha(raw), createdAt: new Date().toISOString(), executionMode: 'reuse-existing-model-output', newModelRequests: 0,
    evaluatorSha256: sha(readFileSync(new URL('./oracle.mjs', import.meta.url))), changes, human_annotation: null, releaseDecision: 'not-evaluated', items: [] };
  for (const item of [...run.cases, ...run.journeys.flatMap(row => row.turns)]) {
    const scenario = scenarios.find(row => row.id === item.id);
    if (!scenario || sha(JSON.stringify(scenario.input)) !== sha(JSON.stringify(item.input))) throw new Error('CORRECTION_INPUT_MISMATCH');
    const evaluation = item.artifact ? evaluateAcquisitionDecision(scenario, item.artifact.decision) : item.evaluation;
    result.items.push({ id: item.id, artifactSha256: item.artifact?.sha256 || null, originalEvaluation: item.evaluation, evaluation });
  }
  const out = path.join(root, 'evaluation-correction.json');
  writeFileSync(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ output: out, evaluated: result.items.length, passedBefore: result.items.filter(row => row.originalEvaluation.passed).length, passedAfter: result.items.filter(row => row.evaluation.passed).length, newModelRequests: 0 }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
