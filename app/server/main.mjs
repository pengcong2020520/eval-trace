import path from 'node:path';
import { createApplication } from './application.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';

const app = createApplication({ dataDir: process.env.APP_DATA_DIR || path.resolve('.data'), provider: await createReplayProvider() });
const port = Number(process.env.APP_PORT || 4317);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('APP_PORT must be an integer between 0 and 65535');
await app.listen(port);
console.log(`Eval Trace deterministic replay demonstrator: ${app.baseUrl}`);
console.log('Local demo accounts: alice / bob / admin; password: local-demo. No production sandbox is enabled.');
let stopping = false;
async function stop() { if (stopping) return; stopping = true; await app.close(); }
process.on('SIGINT', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); });
