import path from 'node:path';
import { main } from './run.mjs';

// Each invocation exercises a traffic allocation in a separate sandbox.
// It cannot advance a production policy, even when every assertion passes.
const [harness, baseline, experiment, stage, batch, output, destination, extra] = process.argv.slice(2);
if (!harness || !baseline || !experiment || !stage || !batch || !output || extra) {
  throw new Error('Expected harness, baseline package, experiment, stage, batch number and new output directory');
}

try {
  await main(['--harness-root', harness, '--output', output, ...(destination ? ['--p0-url', destination] : [])],
    { experiment, stage, batch: Number(batch), stableRoot: path.resolve(baseline) });
} catch {
  console.error('ACQUISITION_PILOT_FAILED');
  process.exitCode = 1;
}
