import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

function run(command, args, { input = null, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [input ? 'pipe' : 'ignore', capture ? 'pipe' : 'inherit', 'inherit'] });
    let output = ''; if (capture) child.stdout.on('data', (chunk) => { output += chunk; });
    if (input) input.pipe(child.stdin);
    child.on('error', reject); child.on('exit', (code) => code === 0 ? resolve(output) : reject(new Error(`${command} exited ${code}\n${output}`)));
  });
}
const name = `eval-trace-runtime-${randomUUID().slice(0, 8)}`;
const image = 'eval-trace-native-runtime:test';
const tar = spawn('tar', ['-czf', '-', 'package.json', 'package-lock.json', 'app', 'scripts', 'tests'], { stdio: ['ignore', 'pipe', 'inherit'] });
await run('docker', ['build', '-f', 'tests/fixtures/native.Dockerfile', '-t', image, '-'], { input: tar.stdout });
await run('docker', ['network', 'create', '--internal', name]);
try {
  const output = await run('docker', ['run', '--rm', '--network', name, '--cap-drop=ALL', '--cap-add=CHOWN', '--cap-add=SETUID', '--cap-add=SETGID', '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,mode=1777', image, '/bin/sh', '-c', 'node --test tests/native.integration.test.mjs tests/native-shadow.test.mjs tests/native-parent-tools.test.mjs && node scripts/runtime-docker-probe.mjs'], { capture: true });
  process.stdout.write(output);
  if (!output.includes('LINUX_RUNTIME_BOUNDARIES_PASS')) throw new Error('Linux boundary receipt is absent');
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/native-runtime-docker.json', JSON.stringify({ status: 'passed', binaryVersion: '0.154.0', gateway: 'handwritten-native-protocol-fixture', liveModel: false, image, output, capturedAt: new Date().toISOString() }, null, 2));
} finally { await run('docker', ['network', 'rm', name]); }
