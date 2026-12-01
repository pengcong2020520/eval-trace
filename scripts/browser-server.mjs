import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

const dataDir = await mkdtemp(join(tmpdir(), 'eval-trace-browser-'));
const provider = await createReplayProvider();
const app = await createApplication({ dataDir, provider });
await app.listen(Number(process.env.BROWSER_TEST_PORT || 4327));
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await app.close();
  await provider.close?.();
  await rm(dataDir, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
