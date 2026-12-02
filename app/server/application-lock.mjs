import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync, chmodSync, lstatSync, statfsSync } from 'node:fs';
import path from 'node:path';

const owners = new Map(), leases = new WeakMap();
const fail = code => { throw Object.assign(new Error(code), { code }); };
const busy = error => [5, 6].includes(error.errcode) || /database (?:is )?locked|database is busy/i.test(error.message || '');

/** A lifetime SQLite transaction holds a local OS lock, automatically lost on death. */
export function acquireApplicationLock(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dataDir = realpathSync(directory);
  if (owners.has(dataDir)) fail('APP_DATA_DIR_BUSY');
  // Known Linux NFS/SMB types are refused. Other shared filesystems are unsupported.
  if ([0x6969, 0xff534d42, 0xfe534d42].includes(statfsSync(dataDir).type >>> 0)) fail('APP_LOCAL_FILESYSTEM_REQUIRED');
  const filename = path.join(dataDir, 'application-lock.sqlite');
  try { if (!lstatSync(filename).isFile()) fail('APP_LOCK_FILE_INVALID'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let db;
  try {
    db = new DatabaseSync(filename); chmodSync(filename, 0o600);
    db.exec('PRAGMA busy_timeout=250; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE');
    const state = { attached: false, released: false };
    function release() {
      if (state.released) return;
      state.released = true;
      try { db.exec('ROLLBACK'); }
      finally { try { db.close(); } finally { if (owners.get(dataDir) === lease) owners.delete(dataDir); } }
    }
    const lease = Object.freeze({ dataDir, release() { if (!state.attached) release(); } });
    state.release = release; leases.set(lease, state); owners.set(dataDir, lease);
    return lease;
  } catch (error) {
    try { db?.close(); } catch {}
    if (busy(error)) fail('APP_DATA_DIR_BUSY');
    throw error;
  }
}

/** Transfer a bootstrap lease once; its original handle can no longer release it. */
export function claimApplicationLock(directory, supplied = null) {
  const lease = supplied || acquireApplicationLock(directory), state = leases.get(lease);
  if (!state || state.attached || state.released || lease.dataDir !== realpathSync(directory) || owners.get(lease.dataDir) !== lease) fail('APP_LOCK_INVALID');
  state.attached = true;
  return Object.freeze({ dataDir: lease.dataDir, release: state.release });
}
