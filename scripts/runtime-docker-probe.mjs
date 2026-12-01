import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, mkdir, writeFile, chmod, chown, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

assert.equal(process.platform, 'linux'); assert.equal(process.getuid(), 0);
const status = await readFile('/proc/self/status', 'utf8');
assert.match(status, /^NoNewPrivs:\s+1$/m);
const capabilities = BigInt('0x' + status.match(/^CapEff:\s+([0-9a-f]+)$/m)[1]);
assert.equal(capabilities, 0xc1n, 'Only CHOWN, SETUID and SETGID are allowed');
const root = await mkdtemp(path.join(os.tmpdir(), 'runtime-uid-'));
await chmod(root, 0o711);
try {
  const ownerA = path.join(root, 'owner-a'), ownerB = path.join(root, 'owner-b');
  await mkdir(ownerA, { mode: 0o700 }); await mkdir(ownerB, { mode: 0o700 });
  await writeFile(path.join(ownerB, 'private.txt'), 'other-owner-private-data', { mode: 0o600 });
  await chown(path.join(ownerB, 'private.txt'), 20002, 20002); await chown(ownerB, 20002, 20002);
  const inputs = path.join(root, 'inputs'), outputs = path.join(ownerA, 'outputs');
  await mkdir(inputs, { mode: 0o755 }); await writeFile(path.join(inputs, 'source.md'), 'immutable-source', { mode: 0o444 });
  await mkdir(outputs, { mode: 0o700 }); await chown(outputs, 20001, 20001); await chown(ownerA, 20001, 20001);
  const script = `const fs=require('node:fs'),assert=require('node:assert/strict');
    assert.equal(process.getuid(),20001);assert.equal(process.getgid(),20001);assert.ok(process.getgroups().every(g=>g===20001));
    assert.equal(process.env.AGENT_GATEWAY_KEY,undefined);assert.equal(process.env.DATABASE_URL,undefined);assert.equal(process.env.NODE_OPTIONS,undefined);
    assert.equal(fs.readFileSync(process.argv[1]+'/inputs/source.md','utf8'),'immutable-source');
    assert.throws(()=>fs.writeFileSync(process.argv[1]+'/inputs/source.md','bad'),{code:'EACCES'});
    assert.throws(()=>fs.readFileSync(process.argv[1]+'/owner-b/private.txt'),{code:'EACCES'});
    fs.writeFileSync(process.argv[1]+'/owner-a/outputs/result.md','# output',{flag:'wx',mode:0o600});
    assert.throws(()=>fs.writeFileSync(process.argv[1]+'/owner-a/outputs/result.md','overwrite',{flag:'wx'}),{code:'EEXIST'});
    console.log(JSON.stringify({uid:process.getuid(),gid:process.getgid(),supplementaryGroups:process.getgroups().filter(g=>g!==process.getgid()),crossOwnerDenied:true,inputWriteDenied:true,outputCreated:true}));`;
  let output = '';
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script, root], { uid: 20001, gid: 20001, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.on('error', reject); child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`uid probe failed ${code}`)));
  });
  const networkFailure = await fetch('http://1.1.1.1', { signal: AbortSignal.timeout(1500) }).then(() => false, () => true);
  assert.equal(networkFailure, true, 'The internal test network unexpectedly reached public Internet');
  console.log(`LINUX_RUNTIME_BOUNDARIES_PASS ${JSON.stringify({ ...JSON.parse(output), effectiveCapabilities: capabilities.toString(16), noNewPrivileges: true, publicNetworkDenied: true })}`);
} finally {
  // Remove private directories via their own uid; parent intentionally has no DAC_OVERRIDE.
  for (const uid of [20001, 20002]) {
    const directory = path.join(root, uid === 20001 ? 'owner-a' : 'owner-b');
    await new Promise((resolve) => { const child = spawn(process.execPath, ['-e', 'const fs=require("node:fs"),p=require("node:path");for(const name of fs.readdirSync(process.argv[1]))fs.rmSync(p.join(process.argv[1],name),{recursive:true,force:true})', directory], { uid, gid: uid, env: {}, stdio: 'ignore' }); child.once('close', resolve); child.once('error', resolve); });
    await chown(directory, 0, 0);
  }
  await rm(root, { recursive: true, force: true });
}
