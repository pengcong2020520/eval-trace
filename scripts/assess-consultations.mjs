// Offline JSON filter: {reviewers, rows:[{sample,records}], annotations?} on stdin.
// The caller owns the recorded session. This tool cannot authenticate a provider
// or authorize a release. It verifies internal consistency before emitting evidence.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { assessBatch, compareLabels, consensusChecks } from '../app/eval/consultation/batch.mjs';
import { reviewSpans } from '../app/eval/consultation/evidence.mjs';

export function audit({reviewers, rows, annotations = []}) {
  if (!Array.isArray(rows) || !rows.length) throw Error('EMPTY_BATCH');
  const results = assessBatch(rows, reviewers);
  const alignment = compareLabels(results, annotations);
  const sessions = results.map((r,i) => {
    const {chat} = rows[i].sample;
    const evidence = chat.filter(m => m.role === 'ai').flatMap(({pos,text}) =>
      reviewSpans(r,pos,{status:'sent',text}).map(span => ({position:pos,stage:'judge',span})));
    const {reviews, ...summary} = r;
    if (evidence.length !== reviews.length) throw Error('EVIDENCE_UNBOUND');
    return {...summary, checks:consensusChecks(r), evidence};
  });
  return {scope:'diagnostic_only', sessions, alignment};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = audit(JSON.parse(readFileSync(0,'utf8')));
    process.stdout.write(JSON.stringify(result)+'\n');
  } catch {
    // JSON parse and validation errors can contain private text.
    process.stderr.write('INVALID_CONSULTATION_BATCH\n');
    process.exitCode = 1;
  }
}
