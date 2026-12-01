import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const root = resolve('.');
async function walk(dir, suffix) {
  const output = [];
  if (!existsSync(dir)) return output;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) output.push(...await walk(file, suffix));
    else if (suffix.test(entry.name)) output.push(file);
  }
  return output;
}
function slug(value) { return value.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-'); }
function anchors(text) {
  const result = new Set(), seen = new Map();
  for (const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = slug(match[1]), count = seen.get(base) || 0;
    seen.set(base, count + 1); result.add(count ? `${base}-${count}` : base);
  }
  return result;
}
const files = ['README.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', ...await walk('docs', /\.md$/)];
const errors = [];
for (const file of files) {
  const text = await readFile(file, 'utf8');
  const limit = file.startsWith('README') ? 350 : /^docs\/(concepts|guides)\//.test(file) ? 300 : Infinity;
  if (text.split('\n').length > limit) errors.push(`${file}: exceeds ${limit} lines`);
  if (/\/(Users|home)\/[a-zA-Z0-9_-]+|(?:rtk_|sk-bf-|oc_sk_)[a-zA-Z0-9_-]{12,}|(?:ghp_|gho_)[a-zA-Z0-9]{12,}/.test(text)) errors.push(`${file}: personal path or credential in public documentation`);
  if (/赋能|抓手|生态闭环|极致丝滑|降维打击|工业级天花板/.test(text)) errors.push(`${file}: empty promotional language`);
  if ((text.match(/> \[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/g) || []).length > 3) errors.push(`${file}: too many alert blocks`);
  if (/^docs\/(getting-started|guides)\//.test(file)) {
    for (const label of ['Audience', 'Time', 'Prerequisites', 'Result']) if (!text.includes(`**${label}**`)) errors.push(`${file}: missing ${label} information card`);
  }
  for (const match of text.matchAll(/!?\[[^\]]*\]\(([^\s)]+)(?:\s+[^)]*)?\)/g)) {
    const target = match[1];
    if (/^(https?:|mailto:|data:)/.test(target)) continue;
    const [path, anchor] = target.split('#');
    const full = resolve(dirname(file), decodeURIComponent(path || relative(dirname(file), file)));
    if (!full.startsWith(root + '/') && full !== root) { errors.push(`${file}: path outside repository ${target}`); continue; }
    if (!existsSync(full)) { errors.push(`${file}: missing link ${target}`); continue; }
    if (anchor && full.endsWith('.md') && !anchors(await readFile(full, 'utf8')).has(decodeURIComponent(anchor))) errors.push(`${file}: missing anchor ${target}`);
  }
  for (const match of text.matchAll(/`((?:app|scripts|tests)\/[a-zA-Z0-9_./@-]+\.[a-zA-Z0-9]+)`/g)) if (!existsSync(match[1])) errors.push(`${file}: missing source path ${match[1]}`);
}
const source = await readFile('README.md', 'utf8'), mirror = await readFile('README.zh-CN.md', 'utf8');
const hash = createHash('sha256').update(source).digest('hex');
if (!mirror.includes(`Synced-With-Source-SHA256: ${hash}`)) errors.push('Chinese README: source hash is stale');
if ([...source.matchAll(/^#{1,3}\s/gm)].map(m => m[0].trim().length).join() !== [...mirror.matchAll(/^#{1,3}\s/gm)].map(m => m[0].trim().length).join()) errors.push('README mirrors have different heading structure');
const reference = await readFile('docs/reference/env-and-config.md', 'utf8');
const cliReference = await readFile('docs/reference/cli-commands.md', 'utf8');
for (const file of [...await walk('app', /\.(mjs|js)$/), ...await walk('scripts', /\.(mjs|js)$/)]) {
  const text = await readFile(file, 'utf8');
  for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) if (!reference.includes(`\`${m[1]}\``)) errors.push(`${file}: undocumented environment ${m[1]}`);
  if (file.includes('scripts/')) for (const m of text.matchAll(/['"](--[a-z][a-z0-9-]+)['"]/g)) if (!cliReference.includes(`\`${m[1]}\``)) errors.push(`${file}: undocumented CLI flag ${m[1]}`);
}
if (errors.length) throw new Error(errors.join('\n'));
const quickstart = await readFile('docs/getting-started/01-zero-key-quickstart.md', 'utf8');
for (const match of quickstart.matchAll(/```bash\n([\s\S]*?)\n```/g)) {
  if (/^[\s]*[$#]/m.test(match[1])) throw new Error('Quickstart has shell prompts');
  await new Promise((resolveRun, reject) => {
    const child = spawn('bash', ['-e', '-c', match[1]], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Quickstart exceeded 30 seconds')); }, 30000);
    child.on('error', reject);
    child.on('exit', code => { clearTimeout(timer); code === 0 ? resolveRun() : reject(new Error(`Quickstart failed (${code}): ${output}`)); });
  });
}
console.log(`DOCS PASS: ${files.length} documents, internal links, source paths, env/CLI, bilingual source hash and executable quickstart`);
