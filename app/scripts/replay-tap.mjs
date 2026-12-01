import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { defaultTapeDir } from '../runtime/replay-request.mjs';

export function canonicalize(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (typeof value === 'object' && value && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
  }
  throw Object.assign(new Error('Request contains an unsupported JSON value'), { code: 'REPLAY_REQUEST_INVALID' });
}

export function computeRequestFingerprint(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' || !Object.keys(body).length) {
    throw Object.assign(new Error('Replay request must be a nonempty object'), { code: 'REPLAY_REQUEST_INVALID' });
  }
  return createHash('sha256').update(canonicalize(body)).digest('hex');
}

function jsonReply(res, status, code) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: code }));
}

export function createReplayTap({ tapeDir = defaultTapeDir, maxRequestBytes = 262144 } = {}) {
  const root = tapeDir instanceof URL ? fileURLToPath(tapeDir) : path.resolve(tapeDir);
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') return jsonReply(res, 404, 'NOT_FOUND');
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxRequestBytes) { jsonReply(res, 413, 'REPLAY_REQUEST_TOO_LARGE'); return; }
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return jsonReply(res, 400, 'REPLAY_REQUEST_INVALID'); }
      let fp;
      try { fp = computeRequestFingerprint(body); }
      catch { return jsonReply(res, 400, 'REPLAY_REQUEST_INVALID'); }
      let tape;
      try { tape = JSON.parse(await readFile(path.join(root, `${fp}.json`), 'utf8')); }
      catch (error) { return jsonReply(res, error.code === 'ENOENT' ? 428 : 502, error.code === 'ENOENT' ? 'REPLAY_TAPE_MISSING' : 'REPLAY_TAPE_INVALID'); }
      if (tape.schemaVersion !== 1 || tape.fingerprint !== fp || tape.provenance?.kind !== 'handwritten-protocol-fixture'
          || tape.provenance?.liveModel !== false || !Array.isArray(tape.chunksBase64) || !tape.chunksBase64.length
          || tape.chunksBase64.some((c) => typeof c !== 'string' || !c.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(c))
          || computeRequestFingerprint(tape.request) !== fp) return jsonReply(res, 502, 'REPLAY_TAPE_INVALID');
      const frames = tape.chunksBase64.map((c) => Buffer.from(c, 'base64'));
      const digest = createHash('sha256').update(Buffer.concat(frames)).digest('hex');
      if (digest !== tape.responseSha256) return jsonReply(res, 502, 'REPLAY_TAPE_INVALID');
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
      for (const frame of frames) res.write(frame);
      res.end();
    } catch {
      if (!res.headersSent) jsonReply(res, 502, 'REPLAY_TAPE_INVALID');
      else res.destroy();
    }
  });
  return {
    async listen(port = 0, host = '127.0.0.1') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(); });
      });
      return server.address().port;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((e) => e?.code === 'ERR_SERVER_NOT_RUNNING' ? resolve() : e ? reject(e) : resolve()));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    'tape-dir': { type: 'string', default: fileURLToPath(defaultTapeDir) },
    port: { type: 'string', default: '18080' }, host: { type: 'string', default: '127.0.0.1' },
  } });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid --port');
  const tap = createReplayTap({ tapeDir: values['tape-dir'] });
  console.log(`REPLAY_TAP_READY mode=handwritten-protocol-fixture port=${await tap.listen(port, values.host)}`);
  const stop = () => tap.close().then(() => process.exit(0));
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
