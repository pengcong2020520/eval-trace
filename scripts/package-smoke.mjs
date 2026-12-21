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
  for(const name of ['docs','README.zh-CN.md']){try{await stat(name);await cp(name,join(directory,name),{recursive:true});}catch(error){if(error.code!=='ENOENT')throw error;}}
  // Ship the existing JSON Schema validator and its locked runtime closure.
  for (const name of ['ajv','fast-deep-equal','fast-uri','json-schema-traverse','require-from-string']) {
    await cp(join('node_modules',name), join(directory,'node_modules',name), { recursive:true });
  }
  await run('node', ['--input-type=module','-e',`import {evaluateL1Assertions as check} from './app/eval/l1-assertions.mjs';
    if (!check({jsonSchema:{type:'object'}},{job:{status:'completed'},replyText:'{}'}).pass) process.exit(1)`], directory);
  await run('node', ['scripts/smoke.mjs'], directory);
  await run('node', ['--input-type=module','-e',`
    import { withApplication } from './scripts/test-helpers.mjs';
    import assert from 'node:assert/strict';
    await withApplication(async({baseUrl})=>{
      const shell=await fetch(baseUrl+'/traces?trace=example',{headers:{Accept:'text/html'}});
      assert.equal(shell.status,200);
      assert.ok(shell.headers.get('content-security-policy').includes("script-src 'self'"));
      const body=await shell.text();
      const urls=[...body.matchAll(/(?:src|href)="(\\/assets\\/[^"]+)"/g)].map(m=>m[1]);
      assert.ok(urls.length>=2);
      for (const url of urls) assert.equal((await fetch(baseUrl+url)).status,200);
      const api=await fetch(baseUrl+'/traces');
      assert.equal(api.status,401);
    });`], directory);
  await run('tar', ['-czf', artifact, '-C', directory, '.']);
  console.log('DEPLOYMENT PASS: packaged application boots and completes replay workflow');
} finally { await rm(directory, { recursive: true, force: true }); }
