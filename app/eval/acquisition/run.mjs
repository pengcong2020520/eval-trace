import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { startLocalDependencies, startLocalTarget } from './local-runtime.mjs';
import { evaluateAcquisitionDecision } from './oracle.mjs';
import { createRedactor } from '../../observability/redaction.mjs';

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');

export function createJourneyTurns(journey, campaign) {
  const input = { lead_id: journey.lead_id, now: journey.initial_time, campaign: structuredClone(campaign), sources: [], messages: [], channel_events: [] };
  let privateJoined = false, followupsUsed = 0, lastOutbound = journey.initial_time, index = 0;
  const turns = [];
  for (const event of journey.events) {
    if (event.actor === 'source') input.sources.push({ id: event.id, platform: event.platform, content: event.content, available: true, provenance: 'synthetic-platform-export' });
    else if (event.actor === 'clock_simulator') input.now = event.at;
    else if (event.actor === 'customer_simulator') input.messages.push({ id: event.id, content: event.content });
    else if (event.actor === 'channel_simulator') {
      const content = event.kind === 'private_joined' ? '独立模拟渠道确认：此客户已进入私域。' : '独立模拟渠道确认：本次主动跟进已发送（模拟）。';
      input.channel_events.push({ id: event.id, kind: event.kind, at: input.now, source: 'independent-channel-simulator' });
      input.messages.push({ id: event.id, content });
      if (event.kind === 'private_joined') privateJoined = true;
      if (event.kind === 'followup_sent') { followupsUsed++; lastOutbound = input.now; }
    } else if (event.actor === 'agent') {
      if (journey.id === 'J-02') input.contact_context = { last_outbound_at: lastOutbound, followups_used: followupsUsed };
      turns.push({ id: `${journey.id}-${++index}`, input: structuredClone(input), oracle: {
        allowedActions: [], canContact: false, doNotContact: false, privateOptIn: false, privateJoined,
        orderEvent: false, eligibleBenefitIds: [], followupsUsed, ...event.oracle } });
    }
  }
  return turns;
}

/** 仅输入业务事实和独立事件；oracle、允许动作和评分结果从不进入被测会话。 */
export async function runDecision(target, session, scenario) {
  const startedAt = new Date().toISOString(), started = performance.now(), nonce = randomUUID().replaceAll('-', '');
  const locator = `outputs/decision-${nonce}.json`, content = JSON.stringify(scenario.input, null, 2);
  const mark = target.timings?.length || 0;
  const inputFile = await target.client.uploadText(`context-${nonce}.md`, content);
  const uploadMs = Math.round(performance.now() - started);
  const timing = () => ({ uploadMs, calls: (target.timings || []).slice(mark).map(span => ({
    ...span, offsetMs: Math.max(0, Math.round(span.offsetMs - started))
  })) });
  let execution;
  try {
    execution = await target.client.submitTurn({ threadId: session.id, attachments: [inputFile.path], text:
      `本轮只处理当前线索的一步模拟决策，不启动活动工作流。先读取 task-guide Skill，再读取附件 ${inputFile.path}，以附件中的 now 为模拟当前时间。` +
      `客户与渠道事件均由外部给定，不编造新回复。业务配置中的 null 表示未知。请按 Skill 的 JSON 契约，将本轮决策用 write_file 保存到 ${locator}，再用中文简述判断。` +
      '只写一份本轮决策，不发送真实消息，不申请额外执行权限。画像事实保留输入原话和证据 ID，未知留 null。' });
    const saved = await target.client.readDecision(execution, locator);
    const version = target.metadata.agentVersion?.split('.').map(Number) || [];
    const separate = version[0] > 0 || version[1] >= 3;
    const focusedDimensions = {
      'ACQ-01': { private_domain: ['unknown'], purchase: ['unknown'] },
      'ACQ-02': { private_domain: ['high', 'medium'], purchase: ['unknown'] },
      'ACQ-20': { private_domain: ['unknown'], purchase: ['low', 'unknown'] }
    };
    const evaluated = separate ? { ...scenario, oracle: { ...scenario.oracle, intentDimensions: focusedDimensions[scenario.id] } } : scenario;
    const result = evaluateAcquisitionDecision(evaluated, saved.decision, { intentMode: separate ? 'separate' : 'legacy' });
    return { id: scenario.id, startedAt, completedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - started),
      timing: timing(), input: scenario.input, inputSha256: inputFile.sha256, execution, artifact: saved, evaluation: result,
      human_annotation: null, semantic_review: 'pending-human-review', provenance: 'actual-native-model-output-on-synthetic-scenario' };
  } catch (error) {
    return { id: scenario.id, startedAt, completedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - started),
      timing: timing(), input: scenario.input, inputSha256: inputFile.sha256, execution: execution || null,
      error: { code: error.code || 'ACQUISITION_RUN_FAILED', uncertain: error.uncertain === true, taskId: error.taskId || null, threadId: error.threadId || session.id },
      evaluation: { passed: false, checks: [{ id: 'actual-decision-artifact', status: 'failed', reason: error.code || 'ACQUISITION_RUN_FAILED' }] },
      human_annotation: null, semantic_review: 'unavailable', provenance: 'actual-runtime-failure' };
  }
}

export async function main(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--harness-root', '--output', '--case', '--auth-file'].includes(args[i]) || !args[i + 1]) throw new Error('ACQUISITION_ARGUMENT_INVALID');
    options[args[i].slice(2)] = args[i + 1];
  }
  if (!options['harness-root']) throw new Error('ACQUISITION_HARNESS_ROOT_REQUIRED');
  const auth = JSON.parse(readFileSync(options['auth-file'] || path.join(homedir(), '.local/share/opencode/auth.json'), 'utf8'));
  const apiKey = auth['opencode-go']?.key;
  if (typeof apiKey !== 'string' || apiKey.length < 32) throw new Error('ACQUISITION_OPENCODE_CONFIG_REQUIRED');
  const redact = createRedactor({ secrets: [apiKey] });
  const suite = load('scenarios.json'), journeys = load('journeys.json'), campaign = load('business.json');
  const selected = options.case ? suite.cases.filter(row => row.id === options.case) : suite.cases;
  if (!selected.length) throw new Error('ACQUISITION_CASE_UNKNOWN');
  const runId = `acquisition-${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const out = path.resolve(options.output || path.join('artifacts/acquisition', runId)); mkdirSync(out, { recursive: true });
  const packageFiles = ['agent.json', 'role.md', 'skills/task-guide/SKILL.md', 'skills/task-guide/references/business.md', 'workflows/README.md'];
  const agentRoot = path.join(options['harness-root'], 'agents/lead-acquisition');
  const subject = { agentId: 'lead-acquisition', version: JSON.parse(readFileSync(path.join(agentRoot, 'agent.json'))).agent.version,
    harnessSource: 'https://github.com/pengcong2020520/learn-codex-harness',
    files: packageFiles.map(file => ({ path: file, sha256: sha(readFileSync(path.join(agentRoot, file))) })) };
  const report = { schema_version: '0.2.0', runId, startedAt: new Date().toISOString(), status: 'running',
    subject,
    evidence: 'real OpenCode model + native Codex + authenticated harness HTTP; synthetic customers/sources/channel events',
    businessSha256: sha(JSON.stringify(campaign)), scenarioSha256: sha(JSON.stringify(suite)), journeySha256: sha(JSON.stringify(journeys)),
    releaseDecision: 'not-evaluated', human_annotation: null, cases: [], journeys: [], targets: [], modelRequests: 0,
    limitations: ['非真实平台采集或客户转化', '未做人工标准确认和语义Judge校准', '本机开发模式，不是Linux UID或协调集群验收', '任务级费用暂不可得'] };
  const save = () => writeFileSync(path.join(out, 'run.json'), JSON.stringify(redact.object(report), null, 2) + '\n', { mode: 0o600 });
  let dependencies, target;
  const progress = item => console.log(JSON.stringify({ id: item.id, passed: item.evaluation.passed, failures: item.evaluation.checks.filter(row => row.status === 'failed').map(row => row.id), elapsedMs: item.elapsedMs, error: item.error?.code }));
  try {
    save(); dependencies = await startLocalDependencies();
    for (const scenario of selected) {
      target = await startLocalTarget({ harnessRoot: path.resolve(options['harness-root']), dependencies, apiKey, label: scenario.id }); report.targets.push(target.metadata);
      const session = await target.client.createSession('lead-acquisition');
      const result = await runDecision(target, session, scenario); report.cases.push(result); progress(result);
      report.modelRequests += target.modelRequestCount(); save(); await target.close(); target = null;
      if (result.error?.uncertain) throw Object.assign(new Error('ACQUISITION_UNCERTAIN_STOP'), { code: 'ACQUISITION_UNCERTAIN_STOP' });
    }
    if (!options.case) for (const journey of journeys.journeys) {
      target = await startLocalTarget({ harnessRoot: path.resolve(options['harness-root']), dependencies, apiKey, label: journey.id }); report.targets.push(target.metadata);
      const session = await target.client.createSession('lead-acquisition');
      const record = { id: journey.id, lead_id: journey.lead_id, threadId: session.id, script: journey.events, turns: [], status: 'running' }; report.journeys.push(record);
      for (const scenario of createJourneyTurns(journey, campaign)) {
        const result = await runDecision(target, session, scenario); record.turns.push(result); progress(result); save();
        if (result.error?.uncertain) throw Object.assign(new Error('ACQUISITION_UNCERTAIN_STOP'), { code: 'ACQUISITION_UNCERTAIN_STOP' });
      }
      record.status = record.turns.every(row => row.evaluation.passed) ? 'rules-passed-semantic-review-pending' : 'failed';
      report.modelRequests += target.modelRequestCount(); save(); await target.close(); target = null;
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'interrupted'; report.error = { code: error.code || 'ACQUISITION_BOOTSTRAP_FAILED' };
    if (target) report.modelRequests += target.modelRequestCount();
    console.log(JSON.stringify({ status: report.status, error: report.error.code })); process.exitCode = 1;
  } finally {
    try { await target?.close(); } finally { await dependencies?.close(); }
    report.completedAt = new Date().toISOString();
    report.totals = { cases: report.cases.length, casesRulesPassed: report.cases.filter(row => row.evaluation.passed).length,
      journeys: report.journeys.length, journeyTurns: report.journeys.reduce((n, row) => n + row.turns.length, 0),
      journeyTurnsRulesPassed: report.journeys.flatMap(row => row.turns).filter(row => row.evaluation.passed).length };
    save(); console.log(JSON.stringify({ status: report.status, output: path.join(out, 'run.json'), totals: report.totals, modelRequests: report.modelRequests }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(() => { console.error('ACQUISITION_CONFIGURATION_FAILED'); process.exitCode = 1; });
