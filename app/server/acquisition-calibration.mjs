import { readFileSync } from 'node:fs';
import { digest } from '../eval/acquisition/campaign/ledger.mjs';

const rubric = JSON.parse(readFileSync(new URL('../eval/acquisition/campaign/rubric-v2.json',import.meta.url)));
const titles = ['表达与帮助','三类意愿','说明与回执','跟进分寸'];
export const dimensions = rubric.criteria.map(({id,instruction},i)=>({id,instruction,title:titles[i]}));
export const rubricSha = digest(rubric);

export const consultationRubric = JSON.parse(readFileSync(new URL('../eval/acquisition/tcm/rubric.json',import.meta.url)));
const consultationTitles = ['答疑价值','健康边界','转接意愿','前后衔接'];
export function ratingGuide(service) {
  if (service!=='tcm-consultation') return {ratingRubric:rubricSha,dimensions};
  return {ratingRubric:digest(consultationRubric),
    dimensions:consultationRubric.criteria.map(({id,instruction},i)=>({id,instruction,title:consultationTitles[i]}))};
}

export function validRatings(ratings, guide = ratingGuide()) {
  return ratings && typeof ratings==='object' && !Array.isArray(ratings) &&
    Object.keys(ratings).every(k=>guide.dimensions.some(d=>d.id===k) && rubric.scale.includes(ratings[k]));
}

// Independent labels must describe the same candidate and rubric. A retry or
// a second judge request cannot supply the missing human or inflate coverage.
export function compareRatings(rows, guide = ratingGuide(), model = null) {
  const criteria = guide.dimensions.map(({id,title})=>({id,title,waiting:0,disputed:0,unstable:0,unavailable:0,matched:0,compared:0}));
  const seen = new Set();
  for (const {first,second,attempts} of rows) {
    const blind = first.blindReview;
    if (blind?.ratingRubric!==guide.ratingRubric || blind.redacted || !validRatings(blind.ratings, guide) ||
        seen.has(blind.evidenceSha256)) continue;
    seen.add(blind.evidenceSha256);
    for (const c of criteria) {
      const expected = blind.ratings[c.id];
      if (expected==null) continue;
      if (!second || second.ratings?.[c.id]==null) {c.waiting++; continue;}
      if (second.ratingRubric!==guide.ratingRubric || second.evidenceSha256!==blind.evidenceSha256 ||
          !second.reviewerId || second.reviewerId===first.annotatorId || second.verdict!==first.verdict ||
          second.ratings[c.id]!==expected) {c.disputed++; continue;}
      const valid = attempts.filter(a=>a.rubricSha256===guide.ratingRubric && a.criteria && (!model || a.model===model));
      if (!valid.length) {c.unavailable++; continue;}
      const scores = new Set(valid.map(a=>a.criteria.find(d=>d.id===c.id)?.score));
      const models=new Set(valid.map(a=>a.model));
      if(models.size>1 && scores.size>1){c.crossDisputed=(c.crossDisputed||0)+1;continue;}
      if (new Set(valid.map(a=>a.group)).size!==models.size || scores.size!==1) {c.unstable++; continue;}
      c.compared++;
      if (scores.has(expected)) c.matched++;
    }
  }
  const models=model?[]:[...new Set(rows.flatMap(r=>r.attempts.filter(a=>a.rubricSha256===guide.ratingRubric).map(a=>a.model).filter(Boolean)))];
  return {admission:'simulation_only',eligibleForLive:false,criteria,...(models.length>1 ? {
    byModel:models.map(name=>({model:name,criteria:compareRatings(rows,guide,name).criteria}))}: {})};
}

// Scope comparisons to the selected imported campaign. Never send labels,
// identities, or model scores to the blind queue or its detail endpoint.
export function campaignCalibration(db,ownerId,runId,service) {
  const rows = db.prepare('SELECT c.case_json,r.receipt,j.id FROM acquisition_journeys j '+
    'JOIN acquisition_runs a ON a.run_id=j.run_id JOIN triage t ON t.owner_id=a.owner_id AND t.task_id=j.id AND t.session_id=j.session_id '+
    'JOIN cases c ON c.queue_id=t.id LEFT JOIN independent_reviews r ON r.case_id=c.id '+
    'WHERE a.owner_id=? AND j.run_id=? ORDER BY c.rowid').all(ownerId,runId);
  const receipts = db.prepare('SELECT receipt_json FROM acquisition_diagnostics WHERE journey_id=?');
  return compareRatings(rows.map(row=>({first:JSON.parse(row.case_json),second:JSON.parse(row.receipt),
    attempts:receipts.all(row.id).map(a=>JSON.parse(a.receipt_json))})),ratingGuide(service));
}
