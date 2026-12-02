import { spawn, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createRedactor } from '../observability/redaction.mjs';

export const CODEX_VERSION = '0.154.0';
export const DISABLED_FEATURES = Object.freeze(['shell_tool', 'shell_snapshot', 'view_image', 'image_generation', 'multi_agent', 'apps', 'hooks', 'plugins', 'goals']);
export function nativeBinary() {
  const require = createRequire(import.meta.url);
  if (require('@openai/codex/package.json').version !== CODEX_VERSION) throw new Error('Unsupported Codex package version');
  const platform = path.dirname(require.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`));
  const vendor = path.join(platform, 'vendor');
  const candidates = readdirSync(vendor).map((target) => path.join(vendor, target, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex')).filter(existsSync);
  if (candidates.length !== 1) throw new Error('Official native Codex binary not found');
  const probeHome = mkdtempSync(path.join(tmpdir(), 'eval-trace-version-'));
  let version;
  try { version = execFileSync(candidates[0], ['--version'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: probeHome, CODEX_HOME: probeHome } }).trim(); }
  finally { rmSync(probeHome, { recursive: true, force: true }); }
  if (version !== `codex-cli ${CODEX_VERSION}`) throw new Error('Unsupported native Codex version');
  return candidates[0];
}
export class NativeConnection extends EventEmitter {
  constructor({ binaryPath, args, env, cwd, uid, gid, timeoutMs = 180000, maxLineBytes = 2 * 1024 * 1024, toolHandler, secrets = [], signal = null }) {
    super(); Object.assign(this, { binaryPath, args, env, cwd, uid, gid, timeoutMs, maxLineBytes, toolHandler });
    this.redactor = createRedactor({ secrets }); this.pending = new Map(); this.toolCalls = new Map(); this.sequence = 0; this.closed = false;
    this.controller = new AbortController(); this.parentSignal = signal;
    this.onAbort = () => { void this.close().catch((error) => this.emit('fatal', Object.assign(error, { uncertain: true }))); }; signal?.addEventListener('abort', this.onAbort, { once: true });
  }
  async open() {
    this.child = spawn(this.binaryPath, this.args, { env: this.env, cwd: this.cwd, ...(this.uid === undefined ? {} : { uid: this.uid, gid: this.gid }), stdio: ['pipe', 'pipe', 'pipe'] });
    this.exited = new Promise((resolve) => this.child.once('close', (code, signal) => { if (!this.closed) this.fail(Object.assign(new Error('Native Codex exited'), { code: 'NATIVE_RUNTIME_EXITED', uncertain: true })); resolve({ code, signal }); }));
    this.child.on('error', (error) => this.fail(error)); this.child.stdin.on('error', (error) => this.fail(error));
    let buffer = ''; const decoder = new TextDecoder();
    this.child.stdout.on('data', (chunk) => {
      buffer += decoder.decode(chunk, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, boundary).trim(); buffer = buffer.slice(boundary + 1);
        if (Buffer.byteLength(line) > this.maxLineBytes) return this.fail(new Error('Native RPC frame too large'));
        if (!line) continue;
        try { this.receive(JSON.parse(line)); } catch (error) { this.fail(error); }
      }
      if (Buffer.byteLength(buffer) > this.maxLineBytes) this.fail(new Error('Native RPC frame too large'));
    });
    // Native stderr is deliberately not copied to disk; exceptions leave through safe codes.
    this.child.stderr.resume();
    await this.request('initialize', { clientInfo: { name: 'eval_trace', title: 'Eval Trace', version: '0.2.0' }, capabilities: { experimentalApi: true } });
    this.send({ method: 'initialized', params: {} });
    const features = []; let cursor; const seen = new Set();
    do { const page = await this.request('experimentalFeature/list', { limit: 200, ...(cursor ? { cursor } : {}) }); features.push(...page.data); cursor = page.nextCursor; if (cursor && seen.has(cursor)) throw new Error('Feature pagination repeated'); seen.add(cursor); } while (cursor);
    for (const name of DISABLED_FEATURES) if (!features.some((feature) => feature.name === name && feature.enabled === false && feature.stage !== 'removed')) throw new Error(`Native restriction ${name} was not effective`);
    const { config } = await this.request('config/read', { cwd: this.cwd });
    if (config.project_doc_max_bytes !== 0) throw new Error('Native project documents were not disabled');
    this.verified = true;
  }
  send(message) {
    if (this.closed || this.failure) throw this.failure || new Error('Native connection closed');
    if (!this.child.stdin.write(JSON.stringify(message) + '\n')) throw Object.assign(new Error('Native RPC backpressure limit'), { uncertain: true });
  }
  request(method, params) {
    if (this.closed || this.failure) return Promise.reject(this.failure || new Error('Native connection closed'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(Object.assign(new Error('Native RPC timeout'), { code: 'NATIVE_RPC_TIMEOUT', uncertain: true })), this.timeoutMs); timer.unref();
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.send({ id, method, params }); } catch (error) { this.fail(error); }
    });
  }
  receive(message) {
    if (message.id !== undefined && message.method) {
      if (message.method !== 'item/tool/call' || !this.toolHandler) return this.send({ id: message.id, error: { code: -32601, message: 'Unsupported server request' } });
      const p = message.params || {}, key = JSON.stringify([p.threadId, p.turnId, p.callId]), signature = JSON.stringify([p.tool, p.arguments]);
      if ([p.threadId, p.turnId, p.callId].some((id) => typeof id !== 'string' || !id)) return this.send({ id: message.id, result: { success: false, contentItems: [{ type: 'inputText', text: 'Invalid tool identity' }] } });
      let call = this.toolCalls.get(key);
      if (call?.signature !== undefined && call.signature !== signature) return this.send({ id: message.id, result: { success: false, contentItems: [{ type: 'inputText', text: 'Tool identity conflict' }] } });
      if (!call) {
        if (this.toolCalls.size >= 128) { for (const [oldKey, old] of this.toolCalls) if (old.done) this.toolCalls.delete(oldKey); }
        if (this.toolCalls.size >= 128) return this.send({ id: message.id, result: { success: false, contentItems: [{ type: 'inputText', text: 'Tool concurrency limit' }] } });
        call = { signature, done: false };
        const timeout = new AbortController(), toolSignal = AbortSignal.any([this.controller.signal, timeout.signal]);
        const timer = setTimeout(() => timeout.abort(), Math.min(this.timeoutMs, 30000)); timer.unref();
        let onAbort;
        const abort = new Promise((resolve, reject) => { onAbort = () => reject(new Error('Tool execution cancelled')); toolSignal.addEventListener('abort', onAbort, { once: true }); });
        call.promise = Promise.race([Promise.resolve().then(() => { toolSignal.throwIfAborted(); return this.toolHandler(p, { signal: toolSignal }); }), abort])
          .catch(() => ({ success: false, contentItems: [{ type: 'inputText', text: 'Tool execution denied' }] }))
          .finally(() => { clearTimeout(timer); toolSignal.removeEventListener('abort', onAbort); call.done = true; });
        this.toolCalls.set(key, call);
      }
      void call.promise.then((result) => { if (!this.closed && !this.failure) this.send({ id: message.id, result }); }).catch((error) => this.fail(error));
      return;
    }
    if (message.id !== undefined) { const pending = this.pending.get(message.id); if (!pending) return; this.pending.delete(message.id); clearTimeout(pending.timer); message.error ? pending.reject(Object.assign(new Error(this.redactor.text(String(message.error.message || 'Native RPC rejected')).slice(0,2000)), {code:'NATIVE_RPC_REJECTED',rpcMethod:pending.method,nativeCode: message.error.code })) : pending.resolve(message.result); return; }
    this.emit('notification', message);
  }
  fail(error) {
    if (this.failure || this.closed) return;
    this.failure = Object.assign(new Error(this.redactor.text(error.message)), { code: error.code || 'NATIVE_RPC_FAILED', uncertain: true });
    this.controller.abort();
    for (const waiter of this.pending.values()) { clearTimeout(waiter.timer); waiter.reject(this.failure); } this.pending.clear();
    this.emit('fatal', this.failure);
  }
  async signal(name) {
    if (!this.child?.pid || this.child.exitCode !== null || this.child.signalCode !== null) return;
    if (this.uid === undefined) { this.child.kill(name); return; }
    await new Promise((resolve, reject) => { const helper = spawn(process.execPath, ['-e', 'try{process.kill(Number(process.argv[1]),process.argv[2])}catch(e){if(e.code!=="ESRCH")process.exit(1)}', String(this.child.pid), name], { uid: this.uid, gid: this.gid, env: { PATH: '/usr/bin:/bin' }, stdio: 'ignore' }); helper.on('error', reject); helper.once('close', (code) => code === 0 ? resolve() : reject(new Error('Same-uid signal helper failed'))); });
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.controller.abort(); this.parentSignal?.removeEventListener('abort', this.onAbort);
    this.closePromise = (async () => {
      for (const waiter of this.pending.values()) { clearTimeout(waiter.timer); waiter.reject(Object.assign(new Error('Native connection closed'), { uncertain: true })); } this.pending.clear();
      if (!this.child) return;
      this.child.stdin.end(); await this.signal('SIGTERM');
      const timer = setTimeout(() => { void this.signal('SIGKILL'); }, 1500); timer.unref();
      await this.exited; clearTimeout(timer); await Promise.allSettled([...this.toolCalls.values()].map((call) => call.promise));
    })();
    return this.closePromise;
  }
}
