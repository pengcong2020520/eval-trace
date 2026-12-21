import { RAG_ENGINE, PI_ENGINE, wikiVersions, startedDigest, usesWiki, traced, retrievalVersions, grounded, generation } from '../eval/acquisition/tcm/dialogue.mjs';
import { checkSpans, checkTree, traceKey, traceView } from '../eval/acquisition/tcm/trace.mjs';
import { business, SERVICE, VERSION } from '../eval/acquisition/tcm/service.mjs';
import { engine, guided, localChoice } from '../eval/acquisition/tcm/agent.mjs';
import { consultationChecks } from '../eval/acquisition/tcm/checks.mjs';
import { DIRECT_SOURCE, expandDecision, draftIssue } from '../eval/acquisition/campaign/direct.mjs';
import { FREE_MODEL } from '../eval/acquisition/models.mjs';
import { courseChecks, openingPolicy } from '../eval/acquisition/campaign/quality.mjs';
import { validateRouting } from '../eval/acquisition/campaign/routing.mjs';
import { recordBatch, ensureBatchSchema } from './acquisition-batches.mjs';
import { evaluateL1Assertions } from '../eval/l1-assertions.mjs';
import { registerTrials, agentStability } from './acquisition-stability.mjs';
import { bindReviewSources, ensureDiagnosticSchema, diagnosticEvidence } from './acquisition-diagnostics.mjs';
import { digest } from '../eval/acquisition/campaign/ledger.mjs';
import { createPopulation } from '../eval/acquisition/campaign/population.mjs';
import { asksAboutFees, terminalChecks } from '../eval/acquisition/campaign/terminal.mjs';
import { buildConversation } from '../eval/acquisition/campaign/report.mjs';
import { assertSafeExport } from '../eval/dataset-export.mjs';
import { enqueueOrMergeTriage, positiveSampleDecision, selectGreenAuditSample, formatTriageItem } from './triage.mjs';

// Keep imported evidence out of the dispatchable task table. Neither a model request
// nor an annotation is created when a campaign is received or retried.
export function ensureAcquisitionSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS acquisition_runs(
      run_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, sha256 TEXT NOT NULL, created_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS acquisition_journeys(
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES acquisition_runs(run_id),
      lead_id TEXT NOT NULL, session_id TEXT NOT NULL, trace_id TEXT UNIQUE NOT NULL,
      evidence_json TEXT NOT NULL, UNIQUE(run_id,lead_id));
    CREATE TABLE IF NOT EXISTS acquisition_trials(
      journey_id TEXT PRIMARY KEY REFERENCES acquisition_journeys(id),
      group_sha TEXT NOT NULL,execution_sha TEXT NOT NULL,passed INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS acquisition_trials_group ON acquisition_trials(group_sha);
  `);
  ensureDiagnosticSchema(db);
  ensureBatchSchema(db);
}

function fail(status, code) { throw Object.assign(new Error(code), { status, code }); }
function requireValid(value) { if (!value) fail(400, 'ACQUISITION_EVIDENCE_INVALID'); }

function verifyEvents(report, ids) {
  let previous = '0'.repeat(64);
  const known = new Map();
  for (const e of report.events) {
    requireValid(e.seq === known.size + 1 && e.id === 'event-' + e.seq && (e.lead_id === null || ids.has(e.lead_id)));
    requireValid(e.parent === null || (known.has(e.parent) && known.get(e.parent).lead_id === e.lead_id));
    requireValid(e.previous_hash === previous && e.hash === digest({
      kind:e.kind, leadId:e.lead_id, at:e.at, parent:e.parent, payload:e.payload, previous
    }));
    previous = e.hash;
    known.set(e.id,e);
  }
  requireValid(report.events[0]?.kind === 'run.created' && report.events[0].payload.runId === report.runId);
  return known;
}

// Only retain numeric spans. The proxy never supplies prompts, header values,
// model reasoning or credentials to the operations console.
function providerCalls(m) {
  if (m.timing===undefined) return null;
  const calls = m.timing?.calls;
  const valid = value=>Number.isSafeInteger(value) && value>=0;
  requireValid(Array.isArray(calls) && calls.length<=128 && valid(m.elapsedMs));
  return calls.map(({offsetMs,setupMs,headersMs,bodyMs,totalMs,status,complete})=>{
    requireValid([offsetMs,setupMs,totalMs].every(valid) && [headersMs,bodyMs].every(v=>v===null || valid(v)) &&
      offsetMs+totalMs <= m.elapsedMs+2 && (status===null || Number.isInteger(status) && status>=100 && status<=599) &&
      typeof complete==='boolean' && (headersMs===null || bodyMs===null || Math.abs(setupMs+headersMs+bodyMs-totalMs)<=2));
    return {offsetMs,setupMs,headersMs,bodyMs,totalMs,status,complete};
  });
}

// A service decision can skip the provider only on a deterministic route.
// Reconstruct the observed transcript and opt-in from the preceding events.
function verifyConsultation(input,events,start,actor) {
  const prior = events.filter(e=>e.seq<start.seq);
  const inbound = prior.filter(e=>e.kind==='customer.message');
  const consent = inbound.find(e=>e.payload.topic==='private-opt-in');
  const channels = prior.filter(e=>e.kind==='channel.message_sent' || e.kind==='channel.private_joined');
  const last = prior.filter(e=>e.kind==='channel.message_sent' || e.kind==='customer.message').at(-1);
  const context = input.contact_context;
  requireValid(digest(input.campaign)===digest(business) && input.sources.length===1 && input.sources[0].content===actor.content &&
    context.private_opt_in===!!consent && context.consent_ref===(consent?.id ?? null) &&
    (!consent || actor.voice.joined && consent.payload.content===actor.voice.first) &&
    context.opted_out===(last?.payload.topic==='end') &&
    context.contact_kind===(!last ? 'initial' : last.kind==='customer.message' && !context.opted_out ? 'reactive' : 'proactive') &&
    input.messages.length===inbound.length && input.messages.every((m,i)=>m.id===inbound[i].id && m.content===inbound[i].payload.content) &&
    input.channel_events.length===channels.length && input.channel_events.every((e,i)=>
      e.id===channels[i].id && 'channel.'+e.kind===channels[i].kind && e.message===channels[i].payload.message));
}

function prepare(report,verifySearch) {
  const direct = report.source===DIRECT_SOURCE;
  const receipts = new Set();
  if (direct) requireValid(!report.routing && openingPolicy(report.subject.version) && report.targets.length===4 &&
    report.targets.every(t=>t.runtime==='opencode-responses' && t.upstreamModel===FREE_MODEL && t.agentVersion===report.subject.version) &&
    report.modelRequests===report.turns.reduce((sum,t)=>sum+t.model.timing.calls.length,0));
  requireValid(report.status === 'completed' && /^campaign-[\w-]{1,110}$/.test(report.runId) &&
    (direct || report.source === 'real-native-codex-with-independent-simulated-platform-users') &&
    typeof report.seed === 'string' && report.seed.length <= 256 && typeof report.subject.version === 'string' &&
    Array.isArray(report.evaluation.people) && report.evaluation.chainVerified === true && report.collectionReplay.idempotent === true &&
    Array.isArray(report.turns) && Array.isArray(report.jobs) && Array.isArray(report.events));
  const population = createPopulation(report.seed);
  const service = population.version==='population-tcm-1';
  requireValid(service===(report.populationVersion==='population-tcm-1') && report.turns.every(t=>guided(t.model.input)===service));
  const ids = new Set(population.actors.map(actor => actor.lead_id));
  requireValid(digest(population) === report.populationSha256 && report.evaluation.people.length === ids.size &&
    Object.keys(report.sources).length === ids.size && report.turns.every(t => ids.has(t.leadId)) &&
    report.jobs.every(j => ids.has(j.lead_id)) && new Set(report.turns.map(t=>t.id)).size === report.turns.length);
  const known = verifyEvents(report, ids);
  if (service) requireValid(direct && ['1.0.0',VERSION,...retrievalVersions].includes(report.subject.version) && report.businessSha256===digest(business) &&
    report.turns.every(t=>(t.model.input.execution_environment?.reply_policy ?? '1.0.0')===report.subject.version) &&
    report.targets.every(t=>t.nativeEngine===(wikiVersions.includes(report.subject.version)?PI_ENGINE:retrievalVersions.includes(report.subject.version)?RAG_ENGINE:engine)) && report.events.filter(e=>e.kind==='channel.message_sent').every(e=>{
      const parent = known.get(e.parent), action = parent?.payload.decision?.next_action;
      return parent?.kind==='agent.decided' && e.payload.message===action?.message && e.payload.type===action?.type;
    }));
  const routes = validateRouting(report,population);
  const threads = new Set();
  return population.actors.map(actor => {
    const id = actor.lead_id, exposure = routes.get(id);
    const person = report.evaluation.people.find(p => p.leadId === id);
    const posts = report.sources[id];
    const expected = population.posts.filter(p => p.platform === actor.platform && p.author.id === actor.author_id);
    requireValid(person?.actorId === actor.id && person.platform === actor.platform && Array.isArray(posts) &&
      posts.length === expected.length && expected.every(p => posts.some(row => digest(row) === digest(p))));
    const turns = report.turns.filter(t => t.leadId === id);
    const events = report.events.filter(e => e.lead_id === id);
    const jobs = report.jobs.filter(j => j.lead_id === id);
    requireValid(turns.length === person.modelTurns && events.filter(e => e.kind === 'agent.decided').length === turns.length);
    const reasons = new Set();
    if (!turns.length || !jobs.length || jobs.some(j => j.state !== 'completed')) reasons.add('task_failed');
    if (!events.some(e => e.kind === 'agent.handoff' || e.kind === 'agent.stop_contact')) reasons.add('terminal_event_missing');
    if (!person.passed || !person.checks?.length || person.checks.some(c => c.passed !== true)) reasons.add('campaign_goal_failed');
    const checks = terminalChecks(events,id);
    const natural = report.seed.startsWith('natural-v2:');
    const version = exposure?.version || report.subject.version;
    if (service) checks.push(...consultationChecks(actor,events));
    else if (natural || openingPolicy(version)) checks.push(...courseChecks(posts,events,version));
    for (const check of checks) if (!check.passed) reasons.add(check.id);
    let thread;
    const steps = turns.map(t => {
      const m = t.model, event = known.get(t.decidedEvent), start = known.get(t.startedEvent);
      requireValid(event?.kind === 'agent.decided' && event.lead_id === id && event.parent === t.startedEvent &&
        event.payload.jobId === t.id && start?.kind === 'agent.started' && start.payload.jobId === t.id &&
        start.payload.inputSha256 === startedDigest(m.input) && m.input.lead_id === id &&
        jobs.some(j => j.id === t.id) && digest(event.payload.decision) === digest(m.artifact?.decision ?? null));
      if (service) verifyConsultation(m.input,events,start,actor);
      const retrieved = service && grounded(m.input);
      let pipeline;
      if (retrieved) {
        generation(m.input);
        if(usesWiki(m.input)){
          requireValid(m.inputSha256===digest(m.input));
          requireValid(!m.input.remembered);
          let audit;
          if(m.artifact || m.input.retrieval.search) requireValid(verifySearch?.(m.input,a=>{audit=a;}));
          if(m.input.retrieval.search) requireValid(audit);
          const delivery=events.find(e=>e.parent===t.decidedEvent && ['channel.message_sent','agent.stop_contact'].includes(e.kind));
          pipeline=traceView(m.input,{audit,spans:traced(m.input)?checkSpans(m):null,
            citations:m.artifact?.decision?.citations,error:m.error?.code,previousIssue:m.rejected?.[0]?.issue,
            delivery:delivery?.kind==='channel.message_sent'?'sent':delivery?'stopped':m.error?'withheld':'unconfirmed'});
          if(delivery) pipeline.receipt=delivery.id;
          if(m.piTree!==undefined) pipeline.tree=checkTree(m.piTree,traceKey(report.runId,id),t.id,pipeline.spans,m.input.retrieval.profile);
          const apiId=m.input.retrieval.search?.receipt.apiId;
          if(apiId){ requireValid(!receipts.has(apiId));receipts.add(apiId); }
        }
        requireValid(report.knowledge?.archive===m.input.retrieval.archive);
      }
      if (!m.artifact?.decision || m.execution?.status !== 'completed' || m.error) reasons.add('task_failed');
      else {
        requireValid(m.execution.threadId && m.execution.threadId === start.payload.threadId &&
          event.payload.artifactSha256 === m.artifact.sha256 && /^[0-9a-f]{64}$/.test(m.artifact.sha256) &&
          m.execution.artifacts.some(a => a.locator === m.artifact.locator && a.revision === m.artifact.sha256));
        requireValid(event.payload.nativeTaskId === m.execution.taskId);
        if (direct) {
          const receipt = m.execution.receipt;
          if (service && localChoice(m.input)) {
            const expected = retrieved ? {local:true} : {choice:0};
            requireValid(m.provenance==='local-consultation-rule' && receipt===null && m.execution.turnId===null &&
              !m.timing.calls.length && !m.rejected.length && !m.execution.tools.length &&
              digest(m.artifact.decision)===m.artifact.sha256 && digest(expandDecision(m.input,expected))===m.artifact.sha256 &&
              m.execution.reply===JSON.stringify(expected));
          } else {
            requireValid(receipt.status==='passed' && receipt.model===FREE_MODEL && receipt.cashCostUsd===0 &&
              m.execution.turnId && m.execution.turnId===receipt.apiId && !receipts.has(receipt.apiId) &&
              m.timing.calls.length===1+m.rejected.length+Number(usesWiki(m.input) && !!m.input.retrieval.search) && m.rejected.length<=1 &&
              m.timing.calls.every(c=>c.complete && c.status===200) &&
              digest(m.execution.tools)===digest(usesWiki(m.input) && m.input.retrieval.search?[{name:'kb_search',status:'completed'}]:[]) &&
              digest(m.artifact.decision)===m.artifact.sha256 && !draftIssue(m.input,m.artifact.decision) &&
              digest(expandDecision(m.input,JSON.parse(m.execution.reply)))===m.artifact.sha256);
            receipts.add(receipt.apiId);
          }
        }
        if (thread && thread !== m.execution.threadId) reasons.add('session_mismatch');
        thread = m.execution.threadId;
      }
      const decisionFailed = !t.executor?.accepted || m.evaluation?.passed !== true || !m.evaluation.checks?.length ||
        m.evaluation.checks.some(c => c.status !== 'passed');
      if (decisionFailed) reasons.add('decision_failed');
      // Link business events to the captured harness turn. The simulated
      // campaign clock and elapsed runtime have different time bases.
      const execution = {
        startedEvent:t.startedEvent, threadId:start.payload.threadId, taskId:event.payload.nativeTaskId,
        turnId:m.execution?.turnId ?? null, inputSha256:start.payload.inputSha256,
        completedAt:Number.isFinite(Date.parse(m.completedAt)) ? m.completedAt : null, reviewRequired:m.execution?.reviewRequired === true,
        elapsedMs:Number.isFinite(m.elapsedMs) && m.elapsedMs>=0 ? m.elapsedMs : null,
        providerCalls:providerCalls(m),runtime:service && localChoice(m.input)?'local-rule':direct?'opencode-responses':'native',
        tools:(m.execution?.tools || []).map(tool=>({name:tool.name,status:tool.status})),
      };
      return { eventId:t.decidedEvent, at:t.at, execution, action:m.artifact?.decision?.next_action?.type,
        ...(pipeline?{pipeline}:{}),
        ...(retrieved ? {retrieval:{archive:m.input.retrieval.archive,...(usesWiki(m.input) && m.input.retrieval.search ? {query:m.input.retrieval.search.query,revision:m.input.retrieval.search.revision}:{}),profile:m.input.retrieval.profile,
          cited:m.input.retrieval.evidence.filter(e=>m.artifact?.decision?.citations?.includes(e.id))
            .map(({id,title,source,line,sha})=>({id,title,source,line,sha}))}} : {}),
        leadStatus:m.artifact?.decision?.lead_status, intents:m.artifact?.decision?.intents,
        failedChecks:(m.evaluation?.checks || []).filter(c=>c.status!=='passed').map(c=>c.id),
        artifactSha256:m.artifact?.sha256, failed:decisionFailed, error:m.error?.code || t.executor?.code || null };
    });
    if (thread) { requireValid(!threads.has(thread)); threads.add(thread); }
    const conversation = buildConversation(report,id);
    const failed = new Set(steps.filter(s=>s.failed).map(s=>s.eventId));
    const messages = new Map(conversation.filter(m=>m.kind==='message').map(m=>[m.id,m.text]));
    const timeline = events.map(e => ({id:e.id,kind:e.kind,at:e.at,parent:e.parent,hash:e.hash,
      ...(messages.has(e.id) ? {text:messages.get(e.id)} : {}),
      ...(e.kind==='agent.started' && exposure ? {version:exposure.version,arm:exposure.arm,bucket:exposure.bucket} : {}),
      ...(e.kind==='shadow.observed' ? {success:e.payload.success,action:e.payload.action,elapsedMs:e.payload.elapsedMs} : {}),
      ...(e.kind==='agent.decided' ? {action:e.payload.decision?.next_action?.type,leadStatus:e.payload.decision?.lead_status} : {}),
      ...(failed.has(e.id) ? {failed:true} : {}),
      ...(e.kind==='customer.message' ? {priceQuestion:asksAboutFees(e)} : {}),
      ...(e.kind==='channel.message_sent' ? {type:e.payload.type} : {}),
      ...(e.kind==='channel.benefit_delivered' ? {benefitId:e.payload.benefit_id} : {}),
      ...(['agent.handoff','agent.stop_contact'].includes(e.kind) ? {channelStatus:e.payload.lead_status} : {}),
    }));
    const terminal = steps.at(-1);
    const summary = { action:terminal?.action, leadStatus:terminal?.leadStatus,
      handoffNotices:events.filter(e => e.kind === 'channel.message_sent' && e.payload.type === 'handoff_notice').length };
    const input = JSON.stringify({ platform:actor.platform, posts:posts.map(p => p.content), campaign:turns[0]?.model.input.campaign });
    const output = [JSON.stringify(summary), ...conversation.map(row => [row.at,row.source === 'sandbox-template' ? 'system' : row.role,row.delivery,row.text].filter(Boolean).join(' '))].join('\n');
    return { leadId:id, platform:actor.platform, runId:report.runId, agentVersion:exposure?.version || report.subject.version,
      exposure:exposure || null, scenarioId:actor.id, relevant:actor.relevant,
      failedGoals:(person.checks || []).filter(c=>!c.passed).map(c=>c.id),
      ...(service ? {reviewVersion:2,service:SERVICE} : natural ? {reviewVersion:2} : {}),
      l1Passed:reasons.size===0 && steps.every(s=>!s.failed),
      source:'imported-acquisition-simulation', input, output, steps, timeline, checks, reasons:[...reasons],
      scenario:digest([report.seed, report.populationSha256 || null, report.businessSha256 || null, id, input]),
      execution:thread ? digest(thread) : null,
      messages:conversation.map(({role,kind,delivery,at,text,source})=>({
        role:source==='sandbox-template'?'system':role,kind,delivery,at,text
      })) };
  });
}

function journeys(db, runId, ownerId) {
  const rows = db.prepare(`SELECT j.*, r.owner_id, r.sha256, r.created_ms, 0 AS step_index,
    q.id AS queue_id, q.source_bucket, q.audit_seed, q.status AS review_status
    FROM acquisition_journeys j JOIN acquisition_runs r USING(run_id)
    LEFT JOIN triage q ON q.task_id=j.id AND q.owner_id=r.owner_id AND q.session_id=j.session_id AND q.step_index=0
    WHERE j.run_id=? AND r.owner_id=? ORDER BY j.lead_id`).all(runId,ownerId);
  if (!rows.length) fail(404,'ACQUISITION_RUN_NOT_FOUND');
  return rows;
}

export function sentText(messages) {
  return messages.filter(m=>m.role==='ai' && m.delivery==='sent').map(m=>m.text).join('\n');
}

// Run only against a fresh execution of the same simulated scenario. A different
// agent version is allowed. Freeze results on import so retries never rewrite history.
function checkRegressions(db,ownerId,item) {
  const cases = db.prepare("SELECT c.case_json FROM cases c JOIN triage t ON t.id=c.queue_id "+
    "WHERE t.owner_id=? AND json_extract(c.case_json,'$.acquisition.scenario')=? "+
    "AND json_extract(c.case_json,'$.targetDataset')='regression'").all(ownerId,item.scenario);
  const checks=[];
  for (const row of cases) {
    const c=JSON.parse(row.case_json);
    if (!item.execution || item.execution===c.acquisition.execution) {
      checks.push({caseId:c.id,status:'unavailable'});
      continue;
    }
    const result=evaluateL1Assertions(c.assertionSpec,{job:{status:item.steps.some(s=>s.failed)?'failed':'completed'},
      replyText:sentText(item.messages)});
    checks.push({caseId:c.id,status:result.pass?'passed':'failed'});
  }
  return checks;
}

export function acquisitionReceipt(db, runId, ownerId) {
  const rows = journeys(db, runId, ownerId);
  const entries = rows.map(row=>{
    const {attempts,signals,...judgeStability}=diagnosticEvidence(db,row.id);
    return {
      leadId:row.lead_id, traceId:row.trace_id, queueId:row.queue_id, bucket:row.source_bucket,
      regressions:JSON.parse(row.evidence_json).regressions || [],
      reviewStatus:row.review_status, agentStability:agentStability(db,row.id),
      judgeStability:{...judgeStability,attempts:attempts.length},
      reasons:[...new Set([...JSON.parse(row.evidence_json).reasons,...signals])]
    };
  });
  return {runId,sha256:rows[0].sha256,journeys:entries};
}

function enqueue(db,row,reasons,sourceBucket,sampling=null,auditSeed=null) {
  return enqueueOrMergeTriage(db, { ownerId:row.owner_id, taskId:row.id, sessionId:row.session_id,
    stepIndex:0, traceId:row.trace_id, reasons, sourceBucket, sampling, auditSeed });
}

export function importAcquisition(db, raw, ownerId, policy, redactor, verifySearch) {
  let report, evidence;
  try {
    report = JSON.parse(raw);
    requireValid(report && !Object.hasOwn(report,'ownerId'));
    evidence = prepare(report,verifySearch);
    assertSafeExport(evidence,redactor);
  } catch { fail(400,'ACQUISITION_EVIDENCE_INVALID'); }
  const { runId } = report, sha = digest(raw.toString('utf8'));
  const existing = db.prepare('SELECT * FROM acquisition_runs WHERE run_id=?').get(runId);
  if (existing) {
    if (existing.owner_id !== ownerId || existing.sha256 !== sha) fail(409,'ACQUISITION_RUN_CONFLICT');
    bindReviewSources(db,report,sha,redactor);
    for (const item of evidence) {
      // Enrich pre-existing imports only from the same immutable bytes.
      db.prepare("UPDATE acquisition_journeys SET evidence_json=? WHERE run_id=? AND lead_id=? AND json_type(evidence_json,'$.messages') IS NULL")
        .run(JSON.stringify(item),runId,item.leadId);
      // Only enrich the verified steps on a byte-identical historical import.
      // Existing regression outcomes and submitted reviews stay intact.
      if(item.steps.some(s=>s.pipeline)) db.prepare("UPDATE acquisition_journeys SET evidence_json=json_set(evidence_json,'$.steps',json(?)) WHERE run_id=? AND lead_id=? AND json_type(evidence_json,'$.steps[0].pipeline') IS NULL")
        .run(JSON.stringify(item.steps),runId,item.leadId);
    }
    recordBatch(db,ownerId,report);
    registerTrials(db,report,evidence);
    return { ...acquisitionReceipt(db,runId,ownerId), duplicate:true };
  }
  db.prepare('INSERT INTO acquisition_runs VALUES(?,?,?,?)').run(runId,ownerId,sha,Date.now());
  for (const item of evidence) {
    item.regressions=checkRegressions(db,ownerId,item);
    if (item.regressions.some(c=>c.status==='failed')) item.reasons.push('regression_failed');
    if (item.regressions.some(c=>c.status==='unavailable')) item.reasons.push('regression_unavailable');
    const trace = digest([runId,item.leadId]);
    const row = { id:'acq-'+trace, session_id:'campaign-'+trace, owner_id:ownerId, trace_id:trace.slice(0,32),
      step_index:0, agent_variant:'acquisition-'+item.platform, attachments_json:'[]', revise_count:0 };
    db.prepare('INSERT INTO acquisition_journeys VALUES(?,?,?,?,?,?)')
      .run(row.id,runId,item.leadId,row.session_id,row.trace_id,JSON.stringify(item));
    if (item.reasons.length) enqueue(db,row,item.reasons,'anomaly_funnel');
    else {
      const sampling = positiveSampleDecision(row,policy.positiveSampleRate);
      if (sampling) enqueue(db,row,['stratified_positive_sample'],'stratified_positive_sample',sampling);
    }
  }
  bindReviewSources(db,report,sha,redactor);
  recordBatch(db,ownerId,report);
  registerTrials(db,report,evidence);
  return { ...acquisitionReceipt(db,runId,ownerId), duplicate:false };
}

export function sampleAcquisition(db,runId,ownerId,{count,seed}) {
  const candidates = journeys(db,runId,ownerId).filter(row => !row.queue_id ||
    (row.source_bucket === 'weekly_green_audit' && row.audit_seed === String(seed)));
  const items = [], sampled = [];
  for (const row of selectGreenAuditSample(candidates,{count,seed})) {
    if (row.queue_id) {
      items.push(formatTriageItem(db.prepare('SELECT * FROM triage WHERE id=?').get(row.queue_id)));
    } else {
      const result = enqueue(db,row,['green_baseline_audit'],'weekly_green_audit',{ method:'weekly_green_audit',seed:String(seed) },String(seed));
      const item = formatTriageItem(result.item);
      items.push(item); sampled.push(item);
    }
  }
  return { items,sampled,sampledCount:sampled.length,alreadyQueuedCount:items.length-sampled.length,
    eligibleCount:candidates.length,count,seed,sourceBucket:'weekly_green_audit' };
}

export function acquisitionContext(db, item) {
  if (!item.task_id.startsWith('acq-')) return null;
  const row = db.prepare('SELECT evidence_json FROM acquisition_journeys WHERE id=? AND session_id=? AND trace_id=?')
    .get(item.task_id,item.session_id,item.trace_id);
  return row ? JSON.parse(row.evidence_json) : null;
}
