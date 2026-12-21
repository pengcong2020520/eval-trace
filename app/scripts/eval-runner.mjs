import { parseArgs } from 'node:util';
import { saveReport } from '../core/cli-store.mjs';
import { runEvaluation } from '../eval/runner.mjs';
import { readJson, report, liveApplicationConfig, cliFailure } from '../eval/cli.mjs';

try {
  const { values } = parseArgs({ options: { 'save-db': { type: 'string' }, mode: { type: 'string', default: 'live' }, dataset: { type: 'string' }, repeat: { type: 'string', default: '1' }, k: { type: 'string', default: '1' }, 'timeout-ms': { type: 'string', default: '180000' }, report: { type: 'string', default: 'artifacts/evaluation.json' } } });
  const data = await readJson(values.dataset);
  const result = await runEvaluation({ ...liveApplicationConfig(), dataset: Array.isArray(data) ? data : data.cases, mode: values.mode, repeat: Number(values.repeat), k: Number(values.k), timeoutMs: Number(values['timeout-ms']) });
  if (values['save-db']) result.savedRun = saveReport(values['save-db'],{
    ...result,repeat:Number(values.repeat),k:Number(values.k),
    results:result.results.map((row,i)=>({...row,input:(data.cases ?? data)[i]?.input ?? (data.cases ?? data)[i]?.prompt})),
  });
  await report(result, values.report);
  if (result.failed || !result.sampleCount) process.exitCode = 1;
} catch (error) { cliFailure(error); }
