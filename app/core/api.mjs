import { createRedactor } from '../observability/redaction.mjs';
import { reject } from './contracts.mjs';
import { manageKeys, principal, traceConfig } from './keys.mjs';
import { migrate } from './migration.mjs';
import { transaction } from './sql.mjs';
import { httpBatch, normalize, otlpBatch } from './telemetry.mjs';
import { pruneTraces, storeSpans, traceDetail, traceList } from './trace-store.mjs';

export function createCore({ db, authenticate, body, platform, env = process.env }) {
  const config = traceConfig(env);
  const local = createRedactor({ secrets: [env.EVAL_TRACE_INGEST_KEY, env.EVAL_JUDGE_API_KEY, env.AGENT_GATEWAY_KEY].filter(Boolean) });
  const redactor = {
    text: value => local.text(platform.redactor.text(value)),
    object: value => local.object(platform.redactor.object(value)),
  };
  migrate(db, redactor);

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
    if (user.role === 'reviewer') reject(403,'REVIEW_ONLY');
    const read = async () => {
      const input = await body(req,false,4*1024*1024);
      // A slow upload cannot complete using a key that has just been revoked.
      principal(db,req,route,authenticate,config);
      return input;
    };
    const context = { db, user, route, url, read, redactor, platform };
    if (url.pathname.startsWith('/api/v1/keys')) return manageKeys(context);
    if (route === 'POST /v1/traces' || route === 'POST /api/v1/traces') {
      if (!['admin','key'].includes(user.role)) reject(403,'ADMIN_REQUIRED');
      const otlp = route === 'POST /v1/traces';
      if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') reject(415,'JSON_REQUIRED');
      if (otlp && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) reject(415,'JSON_REQUIRED');
      const input = await read();
      const raw = otlp ? otlpBatch(input) : httpBatch(input);
      const spans = raw.map(span => normalize(span,redactor));
      const receipt = transaction(db, () => storeSpans(db,spans,{
        ownerId:user.id, source:otlp ? 'otlp' : 'http', provenance:'external-agent',
      }));
      return otlp ? {} : receipt;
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
      return trace;
    }
    reject(404,'ROUTE_NOT_FOUND');
  }
  return { handle, redactor, maintain: () => pruneTraces(db, config) };
}
