import { mkdir, mkdtemp, cp, rm } from 'node:fs/promises';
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
  for (const name of ['app','scripts','package.json','package-lock.json','README.md','README.zh-CN.md',
    'docs','examples/consultation','assets/readme','CONTRIBUTING.md','SECURITY.md','LICENSE']) {
    await cp(name,join(directory,name),{recursive:true});
  }
  // Ship the existing JSON Schema validator and its locked runtime closure.
  for (const name of ['ajv','fast-deep-equal','fast-uri','json-schema-traverse','require-from-string']) {
    await cp(join('node_modules',name), join(directory,'node_modules',name), { recursive:true });
  }
  await run('node', ['--input-type=module','-e',`import {evaluateL1Assertions as check} from './app/eval/l1-assertions.mjs';
    if (!check({jsonSchema:{type:'object'}},{job:{status:'completed'},replyText:'{}'}).pass) process.exit(1)`], directory);
  await run('node', ['scripts/ensure-web.mjs'], directory);
  await run('node', ['scripts/smoke.mjs'], directory);
  await run('node', ['--input-type=module','-e',`
    import { withApplication } from './scripts/test-helpers.mjs';
    import assert from 'node:assert/strict';
    import { readFile } from 'node:fs/promises';
    await withApplication(async({baseUrl})=>{
      const shell=await fetch(baseUrl+'/traces?trace=example',{headers:{Accept:'text/html'}});
      assert.equal(shell.status,200);
      assert.ok(shell.headers.get('content-security-policy').includes("script-src 'self'"));
      const body=await shell.text();
      const urls=[...body.matchAll(/(?:src|href)="(\\/assets\\/[^"]+)"/g)].map(m=>m[1]);
      assert.ok(urls.length>=2);
      for (const page of ['','datasets','experiments','review','rollout','sandbox']) {
        const view=await fetch(baseUrl+'/'+page,{headers:{Accept:'text/html'}});
        assert.equal(view.status,200);
        assert.equal(await view.text(),body);
      }
      const manifest=JSON.parse(await readFile('app/web/dist/.vite/manifest.json','utf8'));
      for(const chunk of Object.values(manifest)){
        urls.push('/'+chunk.file,...(chunk.css||[]).map(name=>'/'+name));
      }
      for (const url of new Set([...urls,'/mark.svg'])) {
        const asset=await fetch(baseUrl+url);
        assert.equal(asset.status,200,url);
        assert.ok((await asset.arrayBuffer()).byteLength>0,url);
      }
      for (const image of ['trace.png','trace-zh.png']) assert.ok((await readFile('assets/readme/'+image)).length>0);
      const api=await fetch(baseUrl+'/traces');
      assert.equal(api.status,401);
    });`], directory);
  await run('tar', ['-czf', artifact, '-C', directory, '.']);
  console.log('DEPLOYMENT PASS: packaged application boots and completes replay workflow');
} finally { await rm(directory, { recursive: true, force: true }); }
