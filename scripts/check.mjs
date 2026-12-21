import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

async function walk(dir) {
  const output = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'dist') output.push(...await walk(path));
    else if (/\.(mjs|js)$/.test(entry.name)) output.push(path);
  }
  return output;
}
let count = 0;
for (const root of ['app', 'scripts', 'tests']) {
  for (const file of await walk(root)) {
    const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (check.status !== 0) throw new Error(`${file}\n${check.stderr}`);
    count++;
  }
}
const types = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc','-p','web','--noEmit'],{stdio:'inherit'});
if (types.status!==0) process.exit(1);
console.log(`SYNTAX PASS: ${count} source files and web TypeScript`);
