import { reviewTurns } from './review-v2.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest } from './ledger.mjs';

/** 语义评审的单位是同一客户的完整轨迹；组合产物明确标为派生证据，不冒充一次模型输出。 */
export function compileJourneyReview(report, sourceSha256, { receipts = report.seed?.startsWith('natural-v2:') || report.populationVersion==='population-tcm-1' } = {}) {
  return { runId: `${report.runId}-journey-review`, status: 'completed', source: report.source?.startsWith('real-opencode-') ? 'derived-journeys-from-opencode-campaign' : 'derived-journeys-from-actual-native-campaign',
    sourceRunId: report.runId, sourceRunSha256: sourceSha256, human_annotation: null, releaseDecision: 'not-evaluated', journeys: [],
    cases: report.evaluation.people.map(person => {
      const turns = report.turns.filter(turn => turn.leadId === person.leadId);
      const last = turns.at(-1)?.model.input;
      const output = receipts ? reviewTurns(report,person.leadId,turns) : { lead_id: person.leadId, decisions: turns.map(turn => ({ at: turn.at, jobId: turn.id,
        decision: turn.model.artifact?.decision || null, sourceArtifactSha256: turn.model.artifact?.sha256 || null })) };
      return { id: person.leadId, provenance: 'assembled-from-actual-model-turns', human_annotation: null,
        input: receipts ? {campaign:last?.campaign || null,sources:report.sources[person.leadId]} : { campaign: last?.campaign || null, sources: report.sources[person.leadId],
          observedEvents: report.events.filter(event => event.lead_id === person.leadId && /^(customer|channel)\./.test(event.kind)),
          contextsAtEachTurn: turns.map(turn => ({ at: turn.at, input: turn.model.input })) },
        artifact: { decision: output, sha256: digest(output), locator: `derived/${person.leadId}.json`, sourceArtifactSha256s: output.decisions.map(row => row.sourceArtifactSha256) } };
    }) };
}
export function main(args = process.argv.slice(2)) {
  if (args.length !== 1) throw new Error('CAMPAIGN_REPORT_REQUIRED');
  const file = path.resolve(args[0]), raw = readFileSync(file), report = JSON.parse(raw);
  if (report.status !== 'completed') throw new Error('CAMPAIGN_COMPLETION_REQUIRED');
  const compiled = compileJourneyReview(report, digest(raw.toString()));
  const out = path.join(path.dirname(file), 'journey-review-input.json');
  writeFileSync(out, JSON.stringify(compiled, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ output: out, people: compiled.cases.length }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
