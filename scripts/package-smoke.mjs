import { mkdir, mkdtemp, cp, rm,stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'eval-trace-package-'));
const artifact = resolve('artifacts/eval-trace.tar.gz');
await mkdir('artifacts', { recursive: true });
function run(command, args, cwd) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolveRun() : reject(new Error(`${command} exited ${code}`)));
  });
}
try {
  for (const name of ['app', 'scripts', 'package.json', 'package-lock.json', 'README.md', 'LICENSE']) await cp(name, join(directory, name), { recursive: true });
  for(const name of ['Dockerfile','compose.yaml','.dockerignore','docs','README.zh-CN.md']){try{await stat(name);await cp(name,join(directory,name),{recursive:true});}catch(error){if(error.code!=='ENOENT')throw error;}}
  await run('node', ['scripts/smoke.mjs'], directory);
  await run('tar', ['-czf', artifact, '-C', directory, '.']);
  console.log('DEPLOYMENT PASS: packaged application boots and completes replay workflow');
} finally { await rm(directory, { recursive: true, force: true }); }
