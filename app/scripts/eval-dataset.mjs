import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cliFailure } from '../eval/cli.mjs';
import {
  assertNoSensitiveLeakage,
  exportDatasetTarget,
  extractInputCases,
  parseSplitRatios,
  writeDatasetExportBundle,
} from '../eval/dataset-export.mjs';
import { fail, nonempty } from '../eval/validation.mjs';

async function loadInputCases(filename) {
  nonempty(filename, 'input file', 2048);
  let rawText;
  try { rawText = await readFile(filename, 'utf8'); } catch { fail('EVAL_INPUT_READ_FAILED'); }
  const trimmed = rawText.trim();
  if (!trimmed) fail('EVAL_DATASET_EMPTY', 'Input dataset file is empty.');
  if (filename.endsWith('.jsonl')) {
    try {
      return trimmed.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
    } catch { fail('EVAL_INPUT_READ_FAILED'); }
  }
  let parsed;
  try { parsed = JSON.parse(trimmed); } catch { fail('EVAL_INPUT_READ_FAILED'); }
  return extractInputCases(parsed);
}

export async function runDatasetCli(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      input: { type: 'string' },
      target: { type: 'string', default: 'regression' },
      'out-dir': { type: 'string', default: 'artifacts/dataset-export' },
      'dataset-version': { type: 'string', default: '0.1.0' },
      'split-ratios': { type: 'string', default: '0.6,0.2,0.2' },
      'min-per-split': { type: 'string', default: '1' },
      seed: { type: 'string', default: 'eval-trace-dspy-v1' },
      'validate-only': { type: 'boolean', default: false },
    },
  });

  if (!values.input) fail('EVAL_INPUT_REQUIRED', '--input is required');
  if (!['regression', 'calibration', 'dspy'].includes(values.target)) {
    fail('INVALID_EXPORT_TARGET', '--target must be regression, calibration, or dspy');
  }
  const minPerSplit = Number(values['min-per-split']);
  if (!Number.isSafeInteger(minPerSplit) || minPerSplit < 1) {
    fail('INVALID_MIN_PER_SPLIT', '--min-per-split must be a positive integer');
  }
  const ratios = parseSplitRatios(values['split-ratios']);
  const cases = await loadInputCases(values.input);
  const exported = exportDatasetTarget(cases, {
    target: values.target,
    datasetVersion: values['dataset-version'],
    ratios,
    minPerSplit,
    seed: values.seed,
  });

  const writtenFiles = values['validate-only']
    ? []
    : await writeDatasetExportBundle(exported, values['out-dir']);

  const summary = {
    mode: values['validate-only'] ? 'validate-only' : 'export',
    target: exported.target,
    datasetVersion: exported.datasetVersion,
    source: exported.source,
    eligibleForLive: exported.manifest.eligibleForLive,
    manifest: exported.manifest,
    writtenFiles,
  };
  assertNoSensitiveLeakage(summary);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const summary = await runDatasetCli();
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    cliFailure(error);
  }
}
