import { mkdtemp, mkdir, lstat, realpath, readFile, writeFile, rm, chmod, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fail, identifier, number, sha256 } from '../data/contracts.mjs';

export class RuntimeCapacity {
  constructor(limit = 4) { number(limit, { min: 1, max: 4, integer: true }); this.limit = limit; this.active = new Map(); this.primaryQueueDepth = 0; }
  reserve(ownerId, { shadow = false } = {}) {
    identifier(ownerId);
    if (this.active.has(ownerId) || this.active.size >= this.limit || (shadow && (this.primaryQueueDepth > 0 || this.active.size >= this.limit - 1))) return null;
    const token = Symbol(ownerId); this.active.set(ownerId, token);
    return () => { if (this.active.get(ownerId) === token) this.active.delete(ownerId); };
  }
}
async function safeFile(root, relative, { write = false } = {}) {
  if (typeof relative !== 'string' || relative.startsWith('/') || relative.includes('\\') || relative.includes('\0') || relative.includes(':')) fail('SHADOW_PATH_REJECTED');
  const parts = relative.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..') || !['inputs', 'drafts', 'outputs'].includes(parts[0]) || (write && !['drafts', 'outputs'].includes(parts[0]))) fail('SHADOW_PATH_REJECTED');
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    try { const info = await lstat(current); if (info.isSymbolicLink() || (i < parts.length - 1 && !info.isDirectory())) fail('SHADOW_SYMLINK_REJECTED'); }
    catch (error) { if (error.code !== 'ENOENT' || !write) throw error; if (i < parts.length - 1) await mkdir(current, { mode: 0o700 }); }
  }
  return current;
}
export function createShadowToolGuard(root, { maxBytes = 262144 } = {}) {
  return async (tool, args, invoke = () => fail('SHADOW_TOOL_NOT_IMPLEMENTED')) => {
    if (tool === 'write_file') {
      const filename = await safeFile(root, args?.path, { write: true });
      if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > maxBytes) fail('SHADOW_WRITE_TOO_LARGE');
      await writeFile(filename, args.content, { flag: 'wx', mode: 0o600 }); return { path: args.path, created: true, isShadow: true };
    }
    if (tool === 'read_file') { const filename = await safeFile(root, args?.path), info = await lstat(filename); if (!info.isFile() || info.size > maxBytes) fail('SHADOW_READ_TOO_LARGE'); const content = await readFile(filename, 'utf8'); return { path: args.path, content }; }
    if (tool === 'skill_read') { if (!args?.skillName || !/^[a-zA-Z0-9_-]{1,80}$/.test(args.skillName)) fail('SHADOW_SKILL_REJECTED'); return invoke(tool, args); }
    // Unknown tools, shell, network and shared-resource writes are never passed through.
    fail('SHADOW_TOOL_DENIED', 403);
  };
}
async function writableDirectories(directory) {
  await chmod(directory, 0o700);
  for (const item of await readdir(directory, { withFileTypes: true })) if (item.isDirectory()) await writableDirectories(path.join(directory, item.name));
}
export class ShadowRunner {
  constructor({ shadowOwnerId, capacity, execute, recordUsage = async () => {}, scratchParent = os.tmpdir() }) { identifier(shadowOwnerId); Object.assign(this, { shadowOwnerId, capacity, execute, recordUsage, scratchParent }); }
  async run({ sourceOwnerId, inputSnapshot, canaryHash, taskId }) {
    identifier(sourceOwnerId); if (sourceOwnerId === this.shadowOwnerId) fail('SHADOW_IDENTITY_NOT_DEDICATED');
    const release = this.capacity.reserve(this.shadowOwnerId, { shadow: true });
    if (!release) return { ran: false, reason: 'primary_capacity_reserved' };
    let root;
    try {
      root = await mkdtemp(path.join(this.scratchParent, 'eval-trace-shadow-'));
      root = await realpath(root);
      for (const directory of ['inputs', 'inputs/uploads', 'drafts', 'outputs']) await mkdir(path.join(root, directory), { recursive: true, mode: 0o700 });
      let bytes = 0;
      for (const file of inputSnapshot.files || []) {
        if (!file.path?.startsWith('inputs/') || typeof file.content !== 'string') fail('SHADOW_INPUT_REJECTED');
        bytes += Buffer.byteLength(file.content); if (bytes > 1048576) fail('SHADOW_INPUT_TOO_LARGE');
        const filename = await safeFile(root, file.path, { write: false }).catch(async (error) => {
          if (error.code !== 'ENOENT') throw error;
          // Snapshot file names are deliberately limited to one pre-created upload directory.
          if (!/^inputs\/uploads\/[a-zA-Z0-9_.-]+$/.test(file.path)) fail('SHADOW_INPUT_REJECTED');
          return path.join(root, file.path);
        });
        if (file.sha256 && sha256(file.content) !== file.sha256) fail('SHADOW_INPUT_HASH_MISMATCH');
        await writeFile(filename, file.content, { flag: 'wx', mode: 0o440 });
      }
      await chmod(path.join(root, 'inputs/uploads'), 0o550); await chmod(path.join(root, 'inputs'), 0o550);
      const result = await this.execute({ ownerId: this.shadowOwnerId, taskId, canaryHash, workspace: root, prompt: inputSnapshot.text, tools: createShadowToolGuard(root), isShadow: true, otelEnvironment: 'shadow', boundary: 'tool-capability-only' });
      if (result?.usage) { number(result.usage.cost, { max: 999999 }); await this.recordUsage(this.shadowOwnerId, { ...result.usage, taskId, isShadow: true }); }
      return { ran: true, boundary: 'tool-capability-only', osIsolated: false, result };
    } finally { try { if (root) { await writableDirectories(root).catch(() => {}); await rm(root, { recursive: true, force: true }); } } finally { release(); } }
  }
}
