import { createRedactor } from '../observability/redaction.mjs';
import { investigation, relatedRequests, runtimeRequests } from './request-store.mjs';
import { replaySpan } from './trace-replay.mjs';
import { diagnoseRequest } from './trace-diagnosis.mjs';
import { reject, requireValue, isObject } from './contracts.mjs';
import { recordEvaluation,requestBindings } from './evaluation-receipts.mjs';
import {registerTrials} from './trial-plans.mjs';
import {requestJudging} from './request-judge.mjs';
import { requestEvaluation } from './request-gates.mjs';
import { manageKeys, principal, traceConfig } from './keys.mjs';
import { migrate } from './migration.mjs';
import { trackGateJobs } from './legacy.mjs';
import { transaction } from './sql.mjs';
import { taxonomyRoute, upgradeSaturation } from './taxonomy.mjs';
import { rolloutRoute } from './rollout.mjs';
import { datasetRoute, protectVersions } from './datasets.mjs';
import { createExperiments } from './experiments.mjs';
import { reviewRoute } from './review.mjs';
import { createEvaluators } from './evaluators.mjs';
import { httpBatch, normalize, otlpBatch } from './telemetry.mjs';
import { pruneTraces, storeSpans, traceDetail, traceList } from './trace-store.mjs';

import defaults from '../eval/defaults.json' with { type: 'json' };
import { iterationRoute } from './iterations.mjs';
import { repairRoute } from './repair-runner.mjs';
import { studiesRoute } from './cause-studies.mjs';
import { issueRoute } from './issues.mjs';
import { conversation, initializeCases, observeCases, badcaseRoute, handleDetection } from './badcases.mjs';

export function createCore({ db, triagePolicy=defaults.triage, authenticate, body, platform, releases, rollout, jobs, provider, baseUrl, demo, liveRunner, localJudge, env = process.env }) {
  const config = traceConfig(env);
  const local = createRedactor({ secrets: [env.EVAL_TRACE_INGEST_KEY, env.EVAL_JUDGE_API_KEY, env.AGENT_GATEWAY_KEY].filter(Boolean) });
  const redactor = {
    text: value => local.text(platform.redactor.text(value)),
    object: value => local.object(platform.redactor.object(value)),
  };
  migrate(db, redactor);
  trackGateJobs(db);
  upgradeSaturation(db);
  protectVersions(db);
  initializeCases(db,triagePolicy);
  const judging=requestJudging({db,config:localJudge,redactor,platform,conversation});
  const evaluators=createEvaluators({db,env,redactor,demo});
  liveRunner?.usePublishedCalibration?.(evaluators.publication);
  const experiments=createExperiments({db,provider,baseUrl,rollout,jobs,redactor,evaluators});

  function audit(user, traceIds) {
    if (user.role !== 'admin' || !traceIds.length) return;
    const viewed = db.prepare(`SELECT t.trace_id FROM traces t JOIN users u ON u.id=t.owner_id
      WHERE t.trace_id IN (SELECT value FROM json_each(?)) AND t.source='runtime' AND u.role='user'
      AND NOT EXISTS(SELECT 1 FROM review_queue q WHERE q.trace_id=t.trace_id OR q.other_trace_id=t.trace_id)
      AND NOT EXISTS(SELECT 1 FROM triage WHERE trace_id=t.trace_id)`).all(JSON.stringify(traceIds));
    if (viewed.length) platform.audit(user.id,'trace_payload_viewed',{traceIds:viewed.map(t => t.trace_id)});
  }

  async function handle(req, url, route) {
    const user = principal(db,req,route,authenticate,config);
    const read = async () => {
      const input = await body(req,false,4*1024*1024,req.method === 'DELETE' || url.pathname.endsWith('/versions'));
      // A slow upload cannot complete using a key that has just been revoked.
      principal(db,req,route,authenticate,config);
      return input;
    };
    const context = { db, user, route, url, read, redactor, platform, demo, conversation };
    if (url.pathname.startsWith('/api/v1/review/')) return reviewRoute(context);
    if (user.role === 'reviewer') reject(403,'REVIEW_ONLY');
    if (url.pathname.startsWith('/api/v1/keys')) return manageKeys(context);
    if(route==='POST /api/v1/trial-plans'){
      if(user.role!=='admin')reject(403,'ADMIN_REQUIRED');
      const input=await read();
      requireValue(JSON.stringify(input)===JSON.stringify(redactor.object(input)),'INVALID_TRIAL_PLAN');
      return transaction(db,()=>registerTrials(db,user.id,input,judging.digest));
    }
    if (route === 'POST /v1/traces' || route === 'POST /api/v1/traces') {
      if (!['admin','key'].includes(user.role)) reject(403,'ADMIN_REQUIRED');
      const otlp = route === 'POST /v1/traces';
      if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') reject(415,'JSON_REQUIRED');
      if (otlp && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) reject(415,'JSON_REQUIRED');
      const input = await read();
      const raw = otlp ? otlpBatch(input) : httpBatch(input);
      const spans = raw.map(span => normalize(span,redactor));
      const receipt = transaction(db, () => {
        const saved=storeSpans(db,spans,{
          ownerId:user.id, source:otlp ? 'otlp' : 'http', provenance:'external-agent',
        });
        observeCases(db,saved.traceIds,triagePolicy);
        if (!otlp) {
          const requests=requestBindings(db,saved.traceIds);
          if (requests.length) saved.requests=requests;
        }
        return saved;
      });
      return otlp ? {} : receipt;
    }
    if (route === 'GET /api/v1/diagnostics') return investigation(db,user,url.searchParams);
    const judge=/^POST \/api\/v1\/traces\/([\w:.@-]+)\/judge$/.exec(route);
    if(judge)return judging.run({user,traceId:judge[1],read,current(){
      const actor=principal(db,req,route,authenticate,config);
      if(actor.role!=='admin'||actor.id!==user.id)reject(403,'ADMIN_REQUIRED');
      return traceDetail(db,actor,judge[1]);
    }});
    const assessment = /^POST \/api\/v1\/traces\/([\w:.@-]+)\/evaluation$/.exec(route);
    if (assessment) {
      if (!['admin','key'].includes(user.role)) reject(403,'ADMIN_REQUIRED');
      const input=redactor.object(await read());
      requireValue(isObject(input),'INVALID_EVALUATION_RECEIPT');
      return transaction(db,()=>{
        const t=traceDetail(db,user,assessment[1]);
        if (user.role==='key'&&t.ownerId!==user.id) reject(404,'TRACE_NOT_FOUND');
        if (!t.metadata.requestTrace) reject(409,'SEALED_REQUEST_REQUIRED');
        const result=recordEvaluation(db,t,input);
        if (!result.duplicate) platform.audit(user.id,'evaluation_received',result);
        return result;
      });
    }
    const replay = /^POST \/api\/v1\/traces\/([\w:.@-]+)\/replay$/.exec(route);
    if (replay) {
      const input = await read();
      const trace = traceDetail(db,user,replay[1]);
      if (!trace.metadata.requestTrace) reject(409,'REPLAY_NOT_VERIFIABLE');
      const span = trace.spans.find(s=>s.spanId===input.spanId);
      if (!span) reject(404,'SPAN_NOT_FOUND');
      audit(user,[trace.traceId]);
      return replaySpan(span,input);
    }
    if (route === 'GET /api/v1/traces') {
      const result = traceList(db,user,url.searchParams);
      audit(user,result.items.map(item => item.traceId));
      return result;
    }
    if (route.startsWith('GET /api/v1/traces/')) {
      let traceId;
      try { traceId = decodeURIComponent(url.pathname.slice('/api/v1/traces/'.length)); }
      catch { reject(400,'INVALID_TRACE_ID'); }
      const trace = traceDetail(db,user,traceId);
      audit(user,[trace.traceId]);
      if (trace.metadata.requestTrace) {
        if(judging.available&&user.role==='admin')trace.localJudge=true;
        trace.analysis = diagnoseRequest(trace.spans,trace.metadata);
        trace.related = relatedRequests(db,trace);
        trace.evaluation = requestEvaluation(db,trace,{analysis:trace.analysis});
      } else if (trace.source==='runtime') {
        trace.related = runtimeRequests(db,trace);
        trace.analysis = diagnoseRequest(trace.spans,trace.metadata);
      }
      return trace;
    }
    if (url.pathname.startsWith('/api/v1/datasets') && ['admin','key'].includes(user.role)) return datasetRoute(context);
    if (url.pathname.startsWith('/api/v1/experiments') && ['admin','key'].includes(user.role)) return experiments.handle(context);
    if (user.role !== 'admin') reject(403,'ADMIN_REQUIRED');
    if (url.pathname.startsWith('/api/v1/iterations/'))return iterationRoute(context);
    if (url.pathname.startsWith('/api/v1/repairs/'))return repairRoute(context);
    if (url.pathname.startsWith('/api/v1/studies/'))return studiesRoute(context);
    if (url.pathname.startsWith('/api/v1/issues')) return issueRoute(context);
    if (url.pathname.startsWith('/api/v1/detection')) return handleDetection(context,evaluators,triagePolicy);
    if (url.pathname.startsWith('/api/v1/badcases')) return badcaseRoute(context);
    if (url.pathname.startsWith('/api/v1/evaluators')) return evaluators.handle(context);
    if (url.pathname.startsWith('/api/v1/rollout/')) return rolloutRoute({ ...context, releases, rollout });
    if (url.pathname.startsWith('/api/v1/taxonomy')) return taxonomyRoute(context);
    reject(404,'ROUTE_NOT_FOUND');
  }
  return { handle, redactor, maintain: () => pruneTraces(db, config),
    close:()=>Promise.all([experiments.close(),evaluators.close(),judging.close()]) };
}
