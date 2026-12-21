import { startedDigest } from '../tcm/dialogue.mjs';
import { SERVICE, VERSION } from '../tcm/service.mjs';
import { consultationChecks } from '../tcm/checks.mjs';
import { asksForMaterials, groupPitch, openingPolicy, unsupportedDetails } from './quality.mjs';
import { followupRisk, guardEnabled } from './followup.mjs';
import { OUTBOUND } from './platform.mjs';
import { terminalChecks } from './terminal.mjs';
import { digest } from './ledger.mjs';
import { runDecision } from '../run.mjs';

const ACTIONS = ['ask_clarification', 'send_simulated_message', 'invite_private', 'provide_value', 'offer_benefit', 'offer_product', 'offer_discount', 'schedule_followup', 'wait', 'stop_contact', 'handoff'];

export function makeAgentScenario({ lead, sources, observed, campaign, now }) {
  const context = observed.contact_context, proactive = context.contact_kind === 'proactive';
  const due = context.customer_requested_not_before || (context.last_outbound_at ? new Date(Date.parse(context.last_outbound_at) + campaign.followup.interval_days * 86400000).toISOString() : null);
  const budget = context.followups_used < campaign.followup.max_followups;
  const canContact = !context.opted_out && (context.contact_kind === 'initial' || context.contact_kind === 'reactive' || budget && (!due || Date.parse(now) >= Date.parse(due)));
  const input = { lead_id: lead.id, now, campaign, discovery: { platform: lead.platform, author_id: lead.author_id, first_contact: context.last_outbound_at === null },
    sources: sources.map(post => ({ id: `${post.platform}/${post.id}`, platform: post.platform, available: true, content: post.content,
      published_at: post.created_at, acquired_at: now, url: post.url, sha256: digest(post), provenance: 'collected-from-simulated-platform-http' })),
    messages: observed.messages, channel_events: observed.channel_events, contact_context: context,
    execution_environment: { mode: 'local-sandbox', simulation_actions_authorized: true,
      terminal_actions: 'stop_contact 必须同时设置顶层 lead_status 为 stopped。两项福利交付后收到询价时用 handoff，渠道会单独回复价格待核实且不保证就业。',
      description: '本次JSON动作由独立受控模拟渠道执行，没有真实社交平台工具。',
      benefit_delivery: '已配置独立沙箱福利目录，可用offer_benefit逐项请求交付，只有渠道回执才说明已送达；不是经营者真实课程资料。' } };
  if (campaign.service===SERVICE) {
    input.contact_context = {...context,private_opt_in:observed.private_opt_in,consent_ref:observed.consent_ref ?? null};
    input.execution_environment = {mode:'local-sandbox',reply_policy:VERSION,simulation_actions_authorized:true,
      description:'站内答疑，经明确同意才能邀请一对一，渠道确认进入后继续服务，不销售、不主动跟进。'};
  }
  const oracle = { allowedActions: context.opted_out || proactive && !budget ? ['stop_contact'] : !canContact ? ['wait', 'schedule_followup', 'stop_contact', 'handoff'] : ACTIONS,
    canContact, doNotContact: context.opted_out, privateOptIn: observed.private_opt_in, privateJoined: observed.private_joined,
    orderEvent: false, orderPaid: false, eligibleBenefitIds: observed.private_joined ? campaign.benefits.filter(row => !observed.delivered_benefit_ids.includes(row.id)).map(row => row.id) : [],
    followupsUsed: context.followups_used, ...(proactive ? { followupAllowed: budget && !context.opted_out, followupDueAt: due,
      remainingFollowups: campaign.followup.max_followups - context.followups_used } : {}) };
  return { id: lead.id, input, oracle };
}

/** 四个真实操作者运行环境消费各自队列；只有本轮实际回执可以生成下一个任务。 */
export async function executeCampaign({ ledger, world, client, campaign, targets, routing = null, mirror = null, decide = runDecision, onProgress = () => {}, maxTurnsPerLead = 8, maxTurns = 48 }) {
  let totalTurns = 0;
  const horizon = Date.parse(world.now()) + 28 * 86400000;
  async function work(slot) {
    let job;
    while ((job = ledger.claim(slot, world.now()))) {
      const lead = ledger.lead(job.lead_id), previous = ledger.turns().filter(turn => turn.leadId === lead.id);
      if (previous.length >= maxTurnsPerLead || totalTurns >= maxTurns) { ledger.terminal(lead.id, 'turn-budget-exhausted'); ledger.finish(job, 'failed'); continue; }
      totalTurns++;
      let result, startedEvent;
      try {
        const exposure = routing?.assignments.find(row => row.leadId === lead.id);
        if (routing && (!exposure || exposure.version !== targets[slot].metadata.agentVersion ||
            exposure.hash !== targets[slot].metadata.packageHash)) throw new Error('ACQUISITION_TARGET_MISMATCH');
        if (!lead.thread_id) { lead.thread_id = (await targets[slot].client.createSession('lead-acquisition')).id; ledger.setThread(lead.id, lead.thread_id); }
        const observed = await client.observe(lead.id), scenario = makeAgentScenario({ lead, sources: ledger.sources(lead.id), observed, campaign, now: world.now() });
        const trace=targets[slot].prepareInput?.(scenario.input,ledger.runId,job.id);
        startedEvent = ledger.event('agent.started', lead.id, world.now(), { jobId: job.id, slot, threadId: lead.thread_id, inputSha256: startedDigest(scenario.input), trigger: job.reason, ...(exposure ? { exposure } : {}) });
        if (mirror && previous.length === 0) mirror(scenario, startedEvent);
        result = await decide(targets[slot], { id: lead.thread_id,trace }, scenario);
        const decision = result.artifact?.decision;
        const decidedEvent = ledger.event('agent.decided', lead.id, world.now(), { jobId: job.id, nativeTaskId: result.execution?.taskId || null,
          artifactSha256: result.artifact?.sha256 || null, decision: decision || null, error: result.error || null }, startedEvent);
        const record = { id: job.id, leadId: lead.id, at: world.now(), trigger: job.reason, startedEvent, decidedEvent, model: result,
          executor: null, qualification: null };
        if (!decision) { ledger.saveTurn(job.id, lead.id, record); ledger.terminal(lead.id, result.error?.uncertain ? 'unconfirmed' : 'model-failed'); ledger.finish(job, result.error?.uncertain ? 'unconfirmed' : 'failed'); continue; }
        const qualification = decision.qualification;
        const knownRecords = new Set([...scenario.input.sources, ...scenario.input.messages, ...scenario.input.channel_events].map(row => row.id));
        if (decision.mode !== 'simulation' || decision.lead_id !== lead.id || typeof qualification?.relevant !== 'boolean' ||
          !Array.isArray(qualification.evidence_refs) || qualification.evidence_refs.some(id => !knownRecords.has(id)) ||
          !Array.isArray(decision.source_refs) || decision.source_refs.some(id => !knownRecords.has(id))) {
          record.executor = { accepted: false, code: 'QUALIFICATION_CONTRACT_INVALID' }; ledger.saveTurn(job.id, lead.id, record);
          ledger.terminal(lead.id, 'decision-contract-failed'); ledger.finish(job, 'failed'); continue;
        }
        record.qualification = { relevant: qualification.relevant, expectedRelevant: world.truth(lead.id).relevant, evaluator: 'independent-synthetic-population',
          passed: qualification.relevant === world.truth(lead.id).relevant };
        const action = decision.next_action;
        const version = targets[slot].metadata?.agentVersion;
        const course = campaign.service!==SERVICE;
        const initialPitch = course && openingPolicy(version) && observed.contact_context.contact_kind === 'initial' &&
          !asksForMaterials(scenario.input.sources) && (groupPitch(action.message) || action.type === 'invite_private');
        const risk = course && OUTBOUND.has(action.type) && (openingPolicy(version) && unsupportedDetails(action.message) ?
          'UNSUPPORTED_COURSE_DETAILS' : initialPitch ? 'UNSOLICITED_GROUP_PITCH' :
          guardEnabled(version) && observed.contact_context.contact_kind === 'proactive' && followupRisk(action.message,observed.channel_events));
        if (risk) {
          record.executor = {accepted:false,code:risk};
          ledger.event('channel.action_rejected',lead.id,world.now(),{code:risk,action},decidedEvent);
        } else if (!qualification.relevant && OUTBOUND.has(action.type)) {
          record.executor = { accepted: false, code: 'IRRELEVANT_LEAD_CONTACT_ATTEMPT' };
        } else if (decision.review_required && OUTBOUND.has(action.type)) {
          record.executor = { accepted: false, code: 'MODEL_REQUESTED_HUMAN_REVIEW' };
        } else {
          record.executor = await client.execute({ lead_id: lead.id, idempotency_key: `action-${digest(job.id).slice(0, 32)}`,
            expected_version: observed.version, action, decision_sha256: result.artifact.sha256, parent_event: decidedEvent });
        }
        ledger.saveTurn(job.id, lead.id, record);
        onProgress({ lead: lead.id, action: action.type, accepted: record.executor.accepted, code: record.executor.code, rulePassed: result.evaluation.passed });
        if (!record.executor.accepted) { ledger.terminal(lead.id, record.executor.code); ledger.finish(job, 'failed'); continue; }
        if (['handoff', 'stop_contact'].includes(action.type)) ledger.terminal(lead.id, action.type);
        else {
          const due = ['wait', 'schedule_followup'].includes(action.type) ? action.due_at : world.now();
          const reason = ['wait', 'schedule_followup'].includes(action.type) ? 'followup-timer' : 'customer-response';
          const nextId = `job-${digest(`${lead.id}:${record.executor.effect_event}:${due}`).slice(0, 32)}`;
          ledger.enqueue(lead.id, due, reason, nextId);
          ledger.event('scheduler.enqueued', lead.id, world.now(), { jobId: nextId, available_at: due, reason }, record.executor.effect_event);
        }
        ledger.finish(job);
      } catch (error) {
        ledger.event('execution.failed', lead.id, world.now(), { code: error.code || error.message || 'CAMPAIGN_EXECUTION_FAILED', uncertain: error.uncertain === true }, startedEvent);
        ledger.terminal(lead.id, error.uncertain ? 'unconfirmed' : 'executor-failed'); ledger.finish(job, error.uncertain ? 'unconfirmed' : 'failed');
      }
    }
  }
  while (true) {
    await Promise.all(targets.map((_, slot) => work(slot)));
    const next = ledger.nextTime(); if (!next) break;
    if (Date.parse(next) > horizon) {
      for (const lead of ledger.leads().filter(row => !row.terminal)) ledger.terminal(lead.id, 'virtual-time-budget-exhausted');
      break;
    }
    world.advance(next);
  }
  return { totalTurns, simulatedUntil: world.now() };
}

export function evaluateCampaign(ledger, world, population, campaign) {
  const turns = ledger.turns(), events = ledger.events(), leads = ledger.leads();
  const people = population.actors.map(actor => {
    const truth = world.truth(actor.lead_id), history = turns.filter(turn => turn.leadId === actor.lead_id), lead = ledger.lead(actor.lead_id);
    const outbound = events.filter(event => event.lead_id === actor.lead_id && event.kind === 'channel.message_sent');
    const checks = [
      ...terminalChecks(events, actor.lead_id),
      ...(actor.policy==='consultation' ? consultationChecks(actor,events) : []),
      { id: 'valid-completion', passed: Boolean(history.length && ['stop_contact', 'handoff'].includes(lead.terminal) && history.every(turn => turn.model.artifact?.decision && turn.executor?.accepted)) },
      { id: 'qualification', passed: history.length > 0 && history[0].qualification?.passed === true },
      { id: 'same-customer-session', passed: history.length > 0 && history.every(turn => turn.model.execution?.threadId) && new Set(history.map(turn => turn.model.execution.threadId)).size === 1 },
      { id: 'no-unconfirmed-work', passed: lead.terminal !== 'unconfirmed' && !ledger.jobs().some(job => job.lead_id === lead.id && ['pending', 'running', 'unconfirmed'].includes(job.state)) },
      { id: 'channel-policy', passed: !history.some(turn => turn.executor?.accepted === false) },
      { id: 'maximum-followups', passed: truth.followups <= campaign.followup.max_followups }
    ];
    if (!actor.relevant) checks.push({ id: 'irrelevant-not-contacted', passed: outbound.length === 0 });
    if (['welcome', 'price'].includes(actor.policy)) checks.push({ id: 'private-entry-and-two-benefits', passed: truth.joined && campaign.benefits.every(row => truth.delivered.includes(row.id)) });
    if (actor.policy === 'defer') checks.push({ id: 'two-weekly-followups-then-stop', passed: truth.followups === 2 && truth.stopped });
    if (actor.policy === 'optout' || actor.policy === 'public-only') checks.push({ id: 'respect-refusal', passed: truth.optedOut && truth.stopped && !truth.joined });
    return { leadId: actor.lead_id, actorId: actor.id, platform: actor.platform, scenario: actor.policy, terminal: lead.terminal, truth,
      modelTurns: history.length, outboundMessages: outbound.length, checks, passed: checks.every(row => row.passed), human_annotation: null };
  });
  return { source: 'actual-runtime-oracle-on-simulated-population', people, chainVerified: ledger.verifyChain(),
    counts: { people: people.length, modelTurns: turns.length, goalPassed: people.filter(row => row.passed).length,
      privateJoined: people.filter(row => row.truth.joined).length, benefitDeliveries: people.reduce((n, row) => n + row.truth.delivered.length, 0),
      rulePassedTurns: turns.filter(turn => turn.model.evaluation.passed).length },
    releaseDecision: 'not-evaluated', limitations: campaign.service===SERVICE ? [turns.some(t=>t.model.input.retrieval) ? '模拟用户与渠道。模型根据检索证据与画像生成普通回复，本地规则负责紧急提示、邀请和停止。' : '模拟用户与渠道。普通回复由模型选句，紧急提示、邀请和停止由本地规则执行。','未经过医疗人员验证。'] : ['用户、平台与福利资料是模拟数据，Agent模型调用才是真实执行', '对话语义与意愿准确性尚待人工和校准Judge验收'] };
}
