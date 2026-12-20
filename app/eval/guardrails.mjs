const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const number = (value, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail('INVALID_NUMBER');
};

export function summarizeGuardrails(tasks, { minSamples = 20, maxErrorRate = 0.02, maxP95Ms = 12000, maxAvgCost = 0.25, maxReviewRate = 0.05, currency = 'CNY', includePartial = false } = {}) {
  if (!Array.isArray(tasks)) fail('INVALID_GUARDRAIL_TASKS');
  number(minSamples, { min: 5, integer: true });
  for (const value of [maxErrorRate, maxReviewRate]) number(value, { max: 1 });
  for (const value of [maxP95Ms, maxAvgCost]) number(value);
  if (!['CNY', 'USD'].includes(currency)) fail('INVALID_CURRENCY');
  const rows = tasks.filter((task) => !task.isShadow && !task.isEval && !task.isSeed);
  if (rows.length < minSamples) return { sufficient: false, samples: rows.length, breached: false };
  // A failed call can have no bill. Missing cost must block promotion,
  // but must not suppress a measurable failure/latency breach.
  for (const row of rows) { number(row.elapsedMs); number(row.cost); }
  const priced = rows.every(row => row.currency === currency && row.costSource === 'live' && row.priceKnown === true);
  if (!priced && !includePartial) fail('GUARDRAIL_PROVENANCE_UNKNOWN');
  const times = rows.map((row) => row.elapsedMs).sort((a, b) => a - b);
  const report = { sufficient: true, samples: rows.length, errorRate: rows.filter((row) => row.status === 'failed').length / rows.length, reviewRate: rows.filter((row) => row.status === 'needs-review').length / rows.length, p95Ms: times[Math.ceil(times.length * 0.95) - 1], avgCost: priced ? rows.reduce((sum, row) => sum + row.cost, 0) / rows.length : null };
  report.breached = report.errorRate > maxErrorRate || report.reviewRate > maxReviewRate || report.p95Ms > maxP95Ms || (priced && report.avgCost > maxAvgCost);
  return report;
}

// A single late or failed call is actionable even when no percentile can
// support promotion or automatic rollback. Never classify it as a breach.
export function lowVolumeWarning(tasks, {minSamples=20,maxP95Ms=12000} = {}) {
  const rows = tasks.filter(t=>!t.isShadow && !t.isEval && !t.isSeed);
  if (!rows.length || rows.length >= minSamples) return null;
  const slow = rows.filter(t=>Number.isFinite(t.elapsedMs) && t.elapsedMs>maxP95Ms);
  const failures = rows.filter(t=>t.status==='failed');
  if (!slow.length && !failures.length) return null;
  const worst = slow.reduce((a,b)=>a?.elapsedMs >= b.elapsedMs ? a : b,null) || failures[0];
  return {samples:rows.length,slow:slow.length,failed:failures.length,limitMs:maxP95Ms,
    elapsedMs:worst.elapsedMs ?? null,traceId:worst.traceId ?? null,eventId:worst.eventId ?? null};
}
