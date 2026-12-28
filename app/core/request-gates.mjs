import {observeStability,observeRequest} from './request-observations.mjs';
import {stabilityEvidence} from './cause-evidence.mjs';

// Read through on every detail request: a judge or another trial may arrive
// after the trace is sealed. Keep this projection out of release/admission SQL.
export function requestEvaluation(db,t,{analysis,stability:panel=stabilityEvidence(db,t),report}={}) {
  const {l1,l2,evidenceHash,session}=observeRequest(db,t,{analysis,report});
  const gates=[l1,l2,observeStability(t,panel)];
  return {version:1,admission:'diagnostic_only',traceId:t.traceId,sessionId:t.sessionId,
    position:t.metadata.requestTrace.position,evidenceHash,gates,complete:gates.every(g=>g.measured),session};
}
