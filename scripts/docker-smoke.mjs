import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { request, login, waitForTask } from './test-helpers.mjs';

const id = randomUUID().slice(0, 8);
const image = `eval-trace:acceptance-${id}`;
const name = `eval-trace-acceptance-${id}`;
async function run(args, capture = false) {
  return new Promise((resolveRun, reject) => {
    const child = spawn('docker', args, { stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let output = '';
    if (capture) { child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; }); }
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolveRun(output.trim()) : reject(new Error(`Docker exited ${code}: ${capture ? output : 'see build output'}`)));
  });
}
let started = false;
try {
  await run(['build', '-t', image, '.']);
  await run(['run', '-d', '--name', name, '--read-only', '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--security-opt', 'no-new-privileges', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m', '--mount', 'type=tmpfs,destination=/data,tmpfs-size=33554432,tmpfs-mode=0700', '-p', '127.0.0.1::4317', image], true);
  started = true;
  const portLine = await run(['port', name, '4317/tcp'], true);
  const port = Number(portLine.split(':').at(-1));
  if (!Number.isInteger(port) || port < 1) throw new Error('No published loopback port');
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    try { await request(baseUrl, '/health'); ready = true; break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!ready) throw new Error('Packaged container never became healthy');
  const scenario = await request(baseUrl, '/demo-scenario');
  const { token } = await login(baseUrl);
  const { id: threadId } = await request(baseUrl, '/sessions', { token, method: 'POST', body: {}, status: 201 });
  const taskId = `docker-${id}`;
  await request(baseUrl, '/messages', { token, method: 'POST', body: { threadId, clientMessageId: taskId, text: scenario.prompt }, status: 202 });
  await waitForTask(baseUrl, token, threadId, taskId, 'waiting');
  await request(baseUrl, '/tasks/confirm', { token, method: 'POST', body: { threadId, taskId }, status: 202 });
  await waitForTask(baseUrl, token, threadId, taskId, 'completed');
  const { entries } = await request(baseUrl, '/workspace?path=outputs', { token });
  if (entries.length !== 1) throw new Error('No unique final artifact');
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/docker-smoke.json', JSON.stringify({ source: 'actual-local-container-with-protocol-fixture', status: 'passed', readOnlyRoot: true, loopbackPort: true, artifactSha256: entries[0].sha256 }, null, 2));
  console.log('DOCKER PASS: read-only image -> authenticated workflow -> verified artifact');
} finally {
  if (started) await run(['rm', '-f', name], true);
  await run(['image', 'rm', image], true).catch(() => {});
}
