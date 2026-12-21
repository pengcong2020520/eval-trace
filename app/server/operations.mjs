import { asksForMaterials, groupPitch } from '../eval/acquisition/campaign/quality.mjs';
import { campaignCalibration } from './acquisition-calibration.mjs';
import { acquisitionPilot } from './acquisition-batches.mjs';
import { diagnosticEvidence } from './acquisition-diagnostics.mjs';
import { inspectStep, journeyQuality, qualityPreview } from './trace-inspection.mjs';
import { traceAttribution, reviewProgress } from './trace-attribution.mjs';

export function campaignSignals(evidence) {
  const events = evidence.timeline || [];
  const has = kind => events.some(event => event.kind === kind);
  const benefits = events.filter(event => event.kind === 'channel.benefit_delivered');
  const joined = has('channel.private_joined');
  const delivered = new Set(benefits.map(event => event.benefitId));
  const complete = delivered.has('free-live-three') && delivered.has('full-course-materials');
  const last = evidence.steps.at(-1);
  const intents = {};
  for (const key of ['communication', 'private_domain', 'purchase']) {
    const level = last?.intents?.[key]?.level;
    intents[key] = !last?.failed && ['high','medium','low'].includes(level) ? level : 'unknown';
  }
  return {
    platform: evidence.platform, turns: evidence.steps.length, intents, replied: has('customer.message'),
    joined, handedOff: has('agent.handoff'), stopped: has('agent.stop_contact'),
    both: complete ? true : delivered.has(undefined) ? null : false,
    regressions: evidence.regressions || [],
  };
}

export function operationsData(db, user, runId) {
  const runs = db.prepare('SELECT r.run_id AS id,r.created_ms AS at,b.stage,b.batch,COALESCE(json_extract(b.meta_json,\'$.version\'),(SELECT json_extract(j.evidence_json,\'$.agentVersion\') FROM acquisition_journeys j WHERE j.run_id=r.run_id LIMIT 1)) AS version '+
    'FROM acquisition_runs r LEFT JOIN acquisition_batches b USING(run_id) WHERE r.owner_id=? ORDER BY r.created_ms DESC,r.rowid DESC LIMIT 50').all(user.id);
  const selected = runId || runs[0]?.id;
  let campaign = null;
  if (selected) {
    const rows = db.prepare('SELECT j.id,j.lead_id,j.trace_id,j.evidence_json,t.status FROM acquisition_journeys j ' +
      'JOIN acquisition_runs r USING(run_id) LEFT JOIN triage t ON t.owner_id=r.owner_id AND t.task_id=j.id AND t.session_id=j.session_id AND t.step_index=0 ' +
      'WHERE r.owner_id=? AND j.run_id=? ORDER BY j.lead_id').all(user.id, selected);
    if (!rows.length) throw Object.assign(new Error('ACQUISITION_RUN_NOT_FOUND'), { status: 404, code: 'ACQUISITION_RUN_NOT_FOUND' });
    const versions = [...new Set(rows.map(r => JSON.parse(r.evidence_json).agentVersion))].sort();
    const service = JSON.parse(rows[0].evidence_json).service;
    const rated = rows.some(r=>JSON.parse(r.evidence_json).reviewVersion===2);
    campaign = { id: selected, ...(service ? {service} : {}), ...(rated ? {calibration:campaignCalibration(db,user.id,selected,service)} : {}), version: versions.join(' / '), source: 'imported-acquisition-simulation',
      leads: rows.map(row => {
        const diagnostics = diagnosticEvidence(db, row.id), evidence = JSON.parse(row.evidence_json);
        return { leadId: row.lead_id, traceId: row.trace_id, review: row.status,
          arm: evidence.exposure?.arm, version: evidence.agentVersion, scenario:evidence.scenarioId,
          attempts: diagnostics.attempts.length, consistent: diagnostics.consistent,
          flagged: !!(diagnostics.signals.length || evidence.reasons.length), ...campaignSignals(evidence) };
      }) };
  }
  const pending = db.prepare("SELECT COUNT(*) AS n FROM triage WHERE status='pending'").get().n;
  const recent = db.prepare("SELECT tr.trace_id AS traceId,tr.status,tr.elapsed_ms AS elapsedMs,tr.created_ms AS at,t.agent_variant AS version, " +
    "json_extract(tr.result_json,'$.usage.source') AS source FROM turns tr JOIN tasks t ON tr.task_id=t.id AND tr.owner_id=t.owner_id " +
    "JOIN users u ON t.owner_id=u.id WHERE t.is_shadow=0 AND substr(u.username,1,11)!='eval_trial_' ORDER BY tr.created_ms DESC,tr.rowid DESC LIMIT 12").all();
  return { runs, campaign, recent, pending, pilot:acquisitionPilot(db,user.id,selected,campaignSignals), review: reviewProgress(db) };
}

// Acquisition evidence belongs to its importer. Runtime incident response
// needs timings and failure codes across owners, never task text or files.
export function operationTrace(db, platform, user, traceId, excerpt) {
  const journey = db.prepare('SELECT j.* FROM acquisition_journeys j JOIN acquisition_runs r USING(run_id) WHERE j.trace_id=? AND r.owner_id=?').get(traceId, user.id);
  if (journey) {
    const acquisition = JSON.parse(journey.evidence_json), diagnostics = diagnosticEvidence(db, journey.id);
    const reasons = [...new Set([...acquisition.reasons, ...diagnostics.signals])];
    const attribution = traceAttribution({ traceId, reasons }, { acquisition, diagnostics });
    const gates=journeyQuality(db,journey.id,acquisition,diagnostics);
    for(const [i,step] of acquisition.steps.entries()){
      step.inspection=inspectStep(traceId,acquisition,i);
      if(excerpt && step.pipeline) for(const c of step.pipeline.context)
        c.excerpt=excerpt(step.retrieval.archive,step.pipeline.revision,c);
    }
    for(const f of attribution.findings){
      const step=acquisition.steps.find(s=>f.refs.includes(s.eventId) || f.refs.includes(s.inspection.receipt));
      if(!step) continue;
      const stage=f.stage==='selection'?'select':f.code.startsWith('semantic:')?'delivery':f.stage;
      const node=step.inspection.nodes.find(n=>n.stage===stage && (!f.observed?.attempt || n.attempt===f.observed.attempt));
      if(node) f.location={event:step.eventId,node:node.spanId};
    }
    return { traceId, leadId: journey.lead_id, source: acquisition.source, messages: acquisition.messages,
      runId:journey.run_id,platform:acquisition.platform,gates,
      events: acquisition.timeline, steps: acquisition.steps, attribution, version:acquisition.agentVersion,
      scenario:acquisition.scenarioId, arm:acquisition.exposure?.arm, bucket:acquisition.exposure?.bucket,
      failedGoals:acquisition.failedGoals, diagnostics:diagnostics.attempts.map(({model,criteria,error}) => ({model,criteria,error})) };
  }
  const turn = db.prepare('SELECT owner_id,task_id FROM turns WHERE trace_id=?').get(traceId);
  if (!turn) return null;
  const steps = db.prepare('SELECT * FROM turns WHERE owner_id=? AND task_id=? ORDER BY created_ms,rowid').all(turn.owner_id, turn.task_id);
  return { traceId, source: 'runtime', steps: steps.map(row => {
    const result = JSON.parse(row.result_json), snapshot = platform.snapshot(row);
    const item = db.prepare('SELECT reasons_json FROM triage WHERE trace_id=? AND owner_id=? AND task_id=?').get(row.trace_id, row.owner_id, row.task_id);
    const reasons = item ? JSON.parse(item.reasons_json) : [];
    return { traceId: row.trace_id, step: row.step_index, elapsedMs: row.elapsed_ms, status: row.status,
      error: result.error?.code || null, source: result.usage?.source || null,
      attribution: traceAttribution({ traceId: row.trace_id, reasons }, { snapshot }),
      spans: (snapshot?.spans || []).map(({ name, status, spanId, parentSpanId, startMs, endMs }) =>
        ({ name, status, spanId, parentSpanId, startMs, endMs })) };
  }) };
}

// Recent search is bounded independently of lifetime ledger size. One row
// per decision keeps a slow step visible even in a long, otherwise fast chat.
export function traceIndex(db, user, quality=false) {
  const journeys = db.prepare(
    'WITH recent AS (SELECT run_id,created_ms FROM acquisition_runs WHERE owner_id=? ORDER BY created_ms DESC,rowid DESC LIMIT 50) ' +
    'SELECT j.id,j.run_id,j.trace_id,j.lead_id,j.evidence_json,r.created_ms FROM recent r JOIN acquisition_journeys j USING(run_id)'
  ).all(user.id);
  const rows = journeys.flatMap(j=>{
    const evidence = JSON.parse(j.evidence_json);
    const gates=quality && journeyQuality(db,j.id,evidence,diagnosticEvidence(db,j.id));
    return evidence.steps.map((step,i)=>{
      const x = step.execution || {};
      return {id:j.trace_id,run:j.run_id,lead:j.lead_id,at:j.created_ms,platform:evidence.platform,
        scenario:evidence.scenarioId,version:evidence.agentVersion,event:step.eventId,step:i+1,
        action:step.action,failed:step.failed,flagged:evidence.l1Passed===false,runtime:x.runtime || 'native',
        ...(gates?{quality:qualityPreview(j.trace_id,evidence,i,gates)}:{}),
        ...(step.pipeline?{route:step.pipeline.route,signals:step.pipeline.findings.map(f=>f.code)}:{}),
        elapsedMs:x.elapsedMs ?? null,calls:x.providerCalls?.length ?? null,tools:x.tools?.length ?? null};
    });
  });
  const runtime = db.prepare(
    'SELECT tr.trace_id AS id,tr.step_index+1 AS step,tr.status,tr.elapsed_ms AS elapsedMs,tr.created_ms AS at,t.agent_variant AS version '+
    'FROM turns tr JOIN tasks t ON tr.owner_id=t.owner_id AND tr.task_id=t.id '+
    'WHERE tr.owner_id=? AND t.is_shadow=0 ORDER BY tr.created_ms DESC,tr.rowid DESC LIMIT 200'
  ).all(user.id);
  return {rows:rows.concat(runtime.map(r=>({...r,platform:'runtime',runtime:'app',failed:r.status==='failed'})))};
}

// The import's scenario fingerprint includes the seed, frozen population,
// business configuration, lead and input. Repeated trials must not inflate N.
export function comparisonIndex(db,user) {
  const rows=db.prepare(
    'WITH recent AS (SELECT run_id,rowid AS ordinal FROM acquisition_runs WHERE owner_id=? ORDER BY created_ms DESC,rowid DESC LIMIT 50) '+
    'SELECT j.id,j.lead_id,j.trace_id,j.evidence_json FROM recent r JOIN acquisition_journeys j USING(run_id) ORDER BY r.ordinal,j.rowid'
  ).all(user.id);
  const cohorts=new Map(),groups=new Map();
  for (const row of rows) {
    const e=JSON.parse(row.evidence_json);
    if (!e.scenario || !e.agentVersion || e.exposure || !e.messages) continue;
    const key=JSON.stringify([row.lead_id,e.scenario]);
    if (!cohorts.has(key)) cohorts.set(key,new Map());
    const versions=cohorts.get(key);
    if (versions.has(e.agentVersion)) continue;
    const first=e.messages.find(m=>m.role==='ai' && m.delivery==='sent');
    const ask=asksForMaterials(e.messages.filter(m=>m.kind==='post').map(m=>({content:m.text})));
    const grade=diagnosticEvidence(db,row.id).attempts[0]?.criteria;
    const item={trace:row.trace_id,version:e.agentVersion,l1:e.l1Passed===true,
      ...(e.service==='tcm-consultation' ? {joined:e.timeline.some(v=>v.kind==='channel.private_joined')} : {}),
      l2:grade ? grade.every(c=>c.score===1) : null, opening:!e.service && first && !ask ? groupPitch(first.text) : null,
      elapsed:e.steps.map(s=>s.execution?.elapsedMs).filter(Number.isFinite)};
    versions.set(e.agentVersion,{item,platform:e.platform,scenario:e.scenarioId});
  }
  for (const versions of cohorts.values()) {
    let previous;
    for (const {item,platform,scenario} of versions.values()) {
      if (previous) {
        const key=JSON.stringify([previous.version,item.version]);
        if (!groups.has(key)) groups.set(key,{before:previous.version,after:item.version,pairs:[]});
        // A middle revision appears on both sides of adjacent pairs. The
        // response redactor treats repeated object identities as cycles.
        groups.get(key).pairs.push({platform,scenario,before:structuredClone(previous),after:item});
      }
      previous=item;
    }
  }
  return {groups:[...groups.values()]};
}
