import { decode, reject } from './contracts.mjs';

export async function rolloutRoute({ db, user, route, url, read, releases, rollout, redactor }) {
  if (route === 'GET /api/v1/rollout/overview') {
    const overview = releases.overview();
    const recent = db.prepare(`SELECT trace_id,status,error_code,elapsed_ms,created_ms FROM traces
      WHERE source='runtime' ORDER BY created_ms DESC,rowid DESC LIMIT 25`).all().map(decode);
    return { ...overview, recent, cohort: rollout.cohortSummary(), guardrails:rollout.guardrailReport(),
      ab: overview.ab ?? rollout.abMetrics() };
  }
  if (route === 'GET /api/v1/rollout/trace') {
    const id = url.searchParams.get('id');
    const trace = db.prepare("SELECT trace_id,error_code AS error,status,elapsed_ms FROM traces WHERE trace_id=? AND source='runtime'").get(id);
    if (!trace) reject(404,'TRACE_NOT_FOUND');
    const spans = db.prepare('SELECT span_id,parent_span_id,name,start_ms,end_ms,status FROM spans WHERE trace_id=? ORDER BY start_ms').all(id);
    return { traceId:id, steps:[{...decode(trace),spans:spans.map(decode)}] };
  }
  if (route === 'PATCH /api/v1/rollout/config') {
    releases.configure(user, redactor.object(await read()));
    return releases.overview();
  }
  if (route === 'POST /api/v1/rollout/simulate') return rollout.simulate(await read());
  if (route === 'POST /api/v1/rollout/advance' || route === 'POST /api/v1/rollout/rollback') {
    const input = redactor.object(await read());
    const start = process.hrtime.bigint();
    releases.change(user,{ ...input, action: url.pathname.split('/').at(-1) });
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    return { ...releases.overview(), elapsedMs };
  }
  const action = /^POST \/api\/v1\/rollout\/incidents\/(\d+)\/(claim|resolve)$/.exec(route);
  if (action) return releases.incident(user, { ...redactor.object(await read()), revision:Number(action[1]), action:action[2] });
  reject(404,'ROUTE_NOT_FOUND');
}
