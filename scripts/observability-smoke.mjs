import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';

const values = Object.fromEntries((await readFile('.env', 'utf8')).split('\n').filter(line => line.includes('=')).map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
const traceId = randomBytes(16).toString('hex');
const spanId = randomBytes(8).toString('hex');
const start = BigInt(Date.now()) * 1000000n;
const payload = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'eval-trace-acceptance' } }] }, scopeSpans: [{ scope: { name: 'eval-trace-fixture' }, spans: [{ traceId, spanId, name: 'protocol-fixture-observability-acceptance', startTimeUnixNano: String(start), endTimeUnixNano: String(start + 1000000n), kind: 1, status: { code: 2, message: 'Synthetic error retained for pipeline acceptance' }, attributes: [
  { key: 'langfuse.trace.name', value: { stringValue: 'protocol-fixture-observability-acceptance' } },
  { key: 'langfuse.session.id', value: { stringValue: 'synthetic-observability-acceptance' } },
  { key: 'langfuse.observation.input', value: { stringValue: 'synthetic secret oc_sk_fixtureNotARealCredential123456 and person@example.test' } },
  { key: 'langfuse.observation.output', value: { stringValue: 'Synthetic pipeline acceptance output' } },
  { key: 'workflow.revise_count', value: { intValue: '0' } },
] }] }] }] };
const code = `const fs=require('node:fs');const x=JSON.parse(fs.readFileSync(0,'utf8'));(async()=>{const no=await fetch('http://collector:4318/v1/traces',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(x.payload)});console.log('DENIED',no.status);const yes=await fetch('http://collector:4318/v1/traces',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+x.token},body:JSON.stringify(x.payload)});console.log('ACCEPTED',yes.status,await yes.text());if(no.status!==401||!yes.ok)process.exitCode=1;})().catch(()=>{console.log('COLLECTOR_TRANSPORT_FAILED');process.exitCode=1})`;
await new Promise((resolve, reject) => {
  const child = spawn('docker', ['run', '--rm', '-i', '--network', 'eval-trace_internal', 'node:24-bookworm-slim', 'node', '-e', code], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  child.stdin.end(JSON.stringify({ payload, token: values.OTEL_INGEST_TOKEN }));
  child.on('error', reject);
  child.on('exit', status => { console.log(output); status === 0 ? resolve() : reject(new Error('Collector ingestion acceptance failed')); });
});
const auth = `Basic ${values.LANGFUSE_OTEL_BASIC_AUTH}`;
const base = `http://127.0.0.1:${values.LANGFUSE_PORT || 3030}`;
let stored;
const deadline = Date.now() + 55000;
while (Date.now() < deadline) {
  const filter = JSON.stringify([{ type: 'string', column: 'traceId', operator: '=', value: traceId }]);
  const reply = await fetch(`${base}/api/public/v2/observations?limit=100&fields=core,io&filter=${encodeURIComponent(filter)}`, { headers: { authorization: auth }, signal: AbortSignal.timeout(5000) });
  if (!reply.ok) throw new Error(`Supported observation lookup HTTP ${reply.status}`);
  const page = await reply.json();
  stored = page.data?.find(item => item.traceId === traceId && item.id === spanId);
  if (stored) break;
  await new Promise(resolve => setTimeout(resolve, 1000));
}
assert.ok(stored, 'The collector must persist the trace in actual Langfuse');
const serialized = JSON.stringify(stored);
assert.ok(typeof stored.input === 'string' && stored.input.includes('synthetic secret'), 'Input must actually be stored; an absent input is not redaction evidence');
assert.ok(stored.input.includes('[REDACTED]') && stored.input.includes('[EMAIL]'), 'Both redaction markers must be present in the stored input');
assert.ok(!serialized.includes('fixtureNotARealCredential123456'), 'Collector must mask the synthetic credential');
assert.ok(!serialized.includes('person@example.test'), 'Collector must mask the synthetic email');
await mkdir('artifacts', { recursive: true });
await writeFile('artifacts/observability-smoke.json', JSON.stringify({ source: 'actual-local-collector-and-langfuse-with-synthetic-span', status: 'passed', traceId, receiverRejectedUnauthenticated: true, storedInLangfuse: true, redactedCredential: true, redactedEmail: true }, null, 2));
console.log(`OBSERVABILITY PASS: authenticated Collector -> actual Langfuse trace ${traceId}, redaction verified`);
