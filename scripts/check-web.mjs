import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dist='app/web/dist';
const manifest=JSON.parse(await readFile(join(dist,'.vite/manifest.json'),'utf8'));
const html=await readFile(join(dist,'index.html'),'utf8');
assert.doesNotMatch(html,/<style\b|\sstyle=|<script(?![^>]*\bsrc=)/i,'Inline CSS and JS violate the server policy');
const visited=new Set();
let total=0;
async function count(entry) {
  if (visited.has(entry)) return;
  visited.add(entry);
  const chunk=manifest[entry];
  assert.ok(chunk,'Unknown chunk '+entry);
  for(const key of chunk.imports ?? []) await count(key);
  if (chunk.file.endsWith('.js')) total+=gzipSync(await readFile(join(dist,chunk.file))).length;
}
await count('index.html');
for(const key of Object.keys(manifest)) if (key.endsWith('/TracesPage.tsx')) await count(key);
assert.ok(total<=110*1024,'Initial JavaScript over 110 KiB gzip: '+total);
console.log('WEB PASS: login and traces use '+total+' bytes of JS gzipped (limit 112640)');
