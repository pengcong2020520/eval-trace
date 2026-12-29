import { fail } from '../eval/validation.mjs';

// Console exports carry neither the server's review decisions nor the
// authenticated annotation receipts required by the archive converter.
export function rejectConsoleSnapshot(rows) {
  if (!Array.isArray(rows) || !rows.some(row => row &&
      ['itemKey', 'split', 'input', 'assertions'].every(key => Object.hasOwn(row, key)))) return;
  fail('EVAL_CONSOLE_SNAPSHOT',
    'This console export needs its original conversation and review records. ' +
    'In Datasets, select the published snapshot and choose Run experiment, or send its versionId to POST /api/v1/experiments with action "run". ' +
    'Use an Agent Pack suite for eval:compare or an authenticated /admin/dataset/export archive for eval:dataset.');
}
