import { fail, number } from '../data/contracts.mjs';

export function summarizeGuardrails(tasks, { minSamples = 20, maxErrorRate = 0.02, maxP95Ms = 12000, maxAvgCost = 0.25, maxReviewRate = 0.05,currency='CNY' } = {}) {
  number(minSamples, { min: 5, integer: true });
  const rows = tasks.filter((task) => !task.isShadow && !task.isEval && !task.isSeed);
  if (rows.length < minSamples) return { sufficient: false, samples: rows.length, breached: false };
  for (const row of rows) { number(row.elapsedMs); number(row.cost); if (row.currency !== currency || row.costSource !== 'live' || row.priceKnown !== true) fail('GUARDRAIL_PROVENANCE_UNKNOWN'); }
  const times = rows.map((row) => row.elapsedMs).sort((a, b) => a - b);
  const report = { sufficient: true, samples: rows.length, errorRate: rows.filter((row) => row.status === 'failed').length / rows.length, reviewRate: rows.filter((row) => row.status === 'needs-review').length / rows.length, p95Ms: times[Math.ceil(times.length * 0.95) - 1], avgCost: rows.reduce((sum, row) => sum + row.cost, 0) / rows.length };
  report.breached = report.errorRate > maxErrorRate || report.reviewRate > maxReviewRate || report.p95Ms > maxP95Ms || report.avgCost > maxAvgCost;
  return report;
}
export class GuardrailMonitor {
  constructor({ router, store, now = Date.now, windowMs = 300000 }) { Object.assign(this, { router, store, now, windowMs }); }
  async check(agentId, actor) {
    const policy = await this.router.policy(agentId);
    if (!['canary', 'ab_50_50'].includes(policy.mode)) return { checked: false };
    const rows = (await this.store.cohort(agentId)).filter((row) => row.variant === policy.canaryVersion && Date.parse(row.createdAt) >= this.now() - this.windowMs && Date.parse(row.createdAt) <= this.now());
    const report = summarizeGuardrails(rows,{currency:policy.currency});
    if (report.breached) { const rollback = this.router.emergencyRollback({ agentId, actor, reason: 'guardrail_breach' }); return { checked: true, report, rollback: { localApplied: true, persisted: (await rollback.persistence).persisted } }; }
    return { checked: true, report };
  }
}
