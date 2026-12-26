import defaults from './defaults.json' with { type: 'json' };

// The plan precedes the observations. A partial upload is never a smaller plan.
export function validRepeat(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 100;
}

export function plannedRepeat(value = defaults.stabilityTrials) {
  if (!validRepeat(value)) throw Object.assign(new Error('INVALID_REPEAT'), {code:'INVALID_REPEAT'});
  return value;
}

export function completeTrials(rows, repeat) {
  if (!validRepeat(repeat) || rows.length !== repeat) return false;
  const trials = new Set();
  for (const row of rows) {
    if (!Number.isInteger(row.trial) || row.trial < 1 || row.trial > repeat || trials.has(row.trial)) return false;
    trials.add(row.trial);
  }
  return true;
}
