import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { digest } from './ledger.mjs';

export function p0Destination(base, token) {
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) ||
      typeof token !== 'string' || !token.trim()) throw new Error('ACQUISITION_P0_CONFIG_REQUIRED');
  return new URL('/admin/acquisition/runs',url);
}

// A lost receipt can be recovered by re-importing the exact same bytes. Never rerun
// a business action to recover a failed submission.
async function publish(file, base, token, diagnostic) {
  const url = p0Destination(base,token);
  if (diagnostic) url.pathname = '/admin/acquisition/diagnostics';
  const raw = readFileSync(file,'utf8'), report = JSON.parse(raw);
  if (report.status !== 'completed') throw new Error('ACQUISITION_RUN_INCOMPLETE');
  const res = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:raw});
  if (!res.ok) throw new Error('ACQUISITION_P0_HTTP_'+res.status);
  const receipt = await res.json();
  if (diagnostic) {
    if (receipt.runId+'-journey-review' !== report.runId || receipt.sourceRunSha256 !== report.sourceRunSha256 ||
      receipt.admission !== 'diagnostic_only' || !Number.isInteger(receipt.added) ||
      !Number.isInteger(receipt.flagged) || !receipt.stability) throw new Error('ACQUISITION_P0_RECEIPT_INVALID');
    writeFileSync(path.join(path.dirname(file),'p0-diagnostic-receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600});
    return receipt;
  }
  if (receipt.runId !== report.runId || receipt.sha256 !== digest(raw) ||
    !Array.isArray(receipt.journeys) || receipt.journeys.length !== report.evaluation.people.length ||
    !report.evaluation.people.every(p => receipt.journeys.some(j => j.leadId === p.leadId && j.traceId))) {
    throw new Error('ACQUISITION_P0_RECEIPT_INVALID');
  }
  writeFileSync(path.join(path.dirname(file),'p0-receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600});
  return receipt;
}

export async function publishRevision(file, experiment, base, token) {
  const url = p0Destination(base,token);
  url.pathname = '/admin/acquisition/revisions';
  const trial = JSON.parse(readFileSync(file,'utf8'));
  if (trial.status !== 'completed') throw new Error('ACQUISITION_RUN_INCOMPLETE');
  const res = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({experiment,trial})});
  if (!res.ok) throw new Error('ACQUISITION_P0_HTTP_'+res.status);
  const receipt = await res.json();
  if (receipt.admission !== 'simulation_only' || receipt.thread !== digest(trial.steps[0].threadId) ||
      receipt.evidence?.length !== trial.steps.length ||
      !trial.steps.every((s,i)=>s.documents[0].revision===receipt.evidence[i].sha256))
    throw new Error('ACQUISITION_P0_RECEIPT_INVALID');
  writeFileSync(path.join(path.dirname(file),'p0-revision-receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600});
  return receipt;
}

export const publishCampaign = (file,base,token) => publish(file,base,token,false);
export const publishDiagnostics = (file,base,token) => publish(file,base,token,true);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const diagnostic = process.argv[4] === '--diagnostics';
  publish(process.argv[2],process.argv[3],process.env.EVAL_P0_TOKEN,diagnostic)
    .then(r=>console.log(JSON.stringify(diagnostic?r:{runId:r.runId,journeys:r.journeys.length,duplicate:r.duplicate})))
    .catch(()=>{console.error('ACQUISITION_P0_IMPORT_FAILED');process.exitCode=1;});
}
