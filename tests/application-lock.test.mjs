import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, symlink, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { acquireApplicationLock, claimApplicationLock } from '../app/server/application-lock.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createServices } from '../app/data/services.mjs';
import { login, request, waitForTask } from '../scripts/test-helpers.mjs';

const fixtureFile = fileURLToPath(import.meta.url);
function provider() {
  const pending = [];
  return { mode: 'replay', generate: () => new Promise((resolve, reject) => pending.push(reject)),
    close: async () => { for (const reject of pending) reject(Object.assign(new Error('Fixture stopped'), { uncertain: true })); } };
}
function fixture(t, dataDir, mode = 'app') {
  const child = spawn(process.execPath, [fixtureFile, '--lock-fixture', dataDir, mode], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const messages = [], waiters = []; let errors = '', ended = false;
  child.stderr.on('data', data => { errors = (errors + data).slice(-4000); });
  child.on('message', message => { messages.push(message); for (const waiter of [...waiters]) waiter(); });
  const exited = new Promise(resolve => child.once('exit', () => { ended = true; for (const waiter of [...waiters]) waiter(); resolve(); }));
  t.after(async () => { if (!ended) child.kill('SIGKILL'); await exited; });
  const next = predicate => new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Fixture timed out: ${errors}`)), 5000);
    function finish(error, value) { clearTimeout(timer); const index = waiters.indexOf(check); if (index >= 0) waiters.splice(index, 1); error ? reject(error) : resolve(value); }
    function check() { const match = messages.find(predicate); if (match) finish(null, match); else if (ended) finish(new Error(`Fixture exited before message: ${errors}`)); }
    waiters.push(check); check();
  });
  return { child, next, exited };
}
async function directory(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-app-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true })); return dir;
}

if (process.argv[2] === '--lock-fixture') {
  const dataDir = process.argv[3], mode = process.argv[4];
  if (mode === 'contend') {
    process.send({ status: 'ready' });
    process.once('message', () => {
      try { const lock = acquireApplicationLock(dataDir); process.send({ status: 'acquired' }); process.once('message', () => { lock.release(); process.disconnect(); }); }
      catch (error) { process.send({ status: 'rejected', code: error.code }); process.disconnect(); }
    });
  } else {
    try {
      const app = createApplication({ dataDir, provider: provider() }); await app.listen(); process.send({ status: 'acquired', baseUrl: app.baseUrl });
      process.once('message', async () => { await app.close(); process.disconnect(); });
    } catch (error) { process.send({ status: 'rejected', code: error.code }); process.disconnect(); }
  }
} else {
  test('one canonical data directory has one application, including same-process aliases', async t => {
    const dir = await directory(t), actual = path.join(dir, 'data'), alias = path.join(dir, 'alias');
    const app = createApplication({ dataDir: actual, provider: provider() }); t.after(() => app.close());
    await symlink(actual, alias);
    assert.throws(() => createApplication({ dataDir: alias, provider: provider() }), { code: 'APP_DATA_DIR_BUSY' });
    await app.close(); await app.close();
    const replacement = createApplication({ dataDir: alias, provider: provider() }); await replacement.close();
  });

  test('a second process and production bootstrap refuse a live directory before altering its running task', { timeout: 15000 }, async t => {
    const dir = await directory(t), holder = fixture(t, dir), info = await holder.next(row => row.status === 'acquired');
    const { token } = await login(info.baseUrl), { id: threadId } = await request(info.baseUrl, '/sessions', { token, method: 'POST', body: {}, status: 201 });
    await request(info.baseUrl, '/messages', { token, method: 'POST', body: { threadId, clientMessageId: 'live-lock-task', text: 'Hold this protocol fixture.' }, status: 202 });
    await waitForTask(info.baseUrl, token, threadId, 'live-lock-task', 'running');
    const rejected = fixture(t, dir); assert.equal((await rejected.next(row => row.status === 'rejected')).code, 'APP_DATA_DIR_BUSY');
    const child = spawn(process.execPath, ['app/server/main.mjs'], { cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, APP_DATA_DIR: dir, APP_PROVIDER: 'native' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', bytes => { stderr += bytes; });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    assert.equal(code, 1); assert.match(stderr, /APP_DATA_DIR_BUSY/); assert.doesNotMatch(stderr, /Native mode requires APP_ADMIN_PASSWORD/);
    await assert.rejects(access(path.join(dir, 'native')), { code: 'ENOENT' });
    const state = await request(info.baseUrl, `/state?threadId=${threadId}`, { token });
    assert.equal(state.queue.jobs[0].status, 'running'); assert.equal(state.session.turns.length, 0);
    holder.child.send('close'); await holder.exited;
    const replacement = createApplication({ dataDir: dir, provider: provider() }); await replacement.close();
  });

  test('a killed holder releases the OS lock and simultaneous recovery admits exactly one process', { timeout: 15000 }, async t => {
    const dir = await directory(t), holder = fixture(t, dir); await holder.next(row => row.status === 'acquired');
    holder.child.kill('SIGKILL'); await holder.exited;
    const contenders = [fixture(t, dir, 'contend'), fixture(t, dir, 'contend')];
    await Promise.all(contenders.map(item => item.next(row => row.status === 'ready')));
    for (const item of contenders) item.child.send('acquire');
    const results = await Promise.all(contenders.map(item => item.next(row => row.status !== 'ready')));
    assert.equal(results.filter(row => row.status === 'acquired').length, 1, JSON.stringify(results));
    assert.deepEqual(results.filter(row => row.status === 'rejected').map(row => row.code), ['APP_DATA_DIR_BUSY']);
    const winner = contenders[results.findIndex(row => row.status === 'acquired')]; winner.child.send('release'); await winner.exited;
    const app = createApplication({ dataDir: dir, provider: provider() }); await app.close();
  });

  test('construction, bootstrap and provider shutdown failures release the application lock', async t => {
    const dir = await directory(t);
    assert.throws(() => createApplication({ dataDir: dir, provider: provider(), tokenLimit: 0 }), /tokenLimit/);
    await new Promise(resolve => setImmediate(resolve));
    const faulty = provider(); faulty.close = async () => { throw new Error('Expected shutdown failure'); };
    const app = createApplication({ dataDir: dir, provider: faulty }); await assert.rejects(app.close(), /Expected shutdown failure/);
    const child = spawn(process.execPath, ['app/server/main.mjs'], { cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, APP_DATA_DIR: dir, APP_PROVIDER: 'native', APP_ADMIN_PASSWORD: '' }, stdio: 'ignore' });
    assert.equal(await new Promise(resolve => child.once('exit', resolve)), 1);
    const replacement = createApplication({ dataDir: dir, provider: provider() }); await replacement.close();
  });

  test('bootstrap leases are unforgeable, single-use and bound to their canonical directory', async t => {
    const dir = await directory(t), other = await directory(t), lease = acquireApplicationLock(dir);
    assert.throws(() => claimApplicationLock(dir, { dataDir: dir, release() {} }), { code: 'APP_LOCK_INVALID' });
    assert.throws(() => claimApplicationLock(other, lease), { code: 'APP_LOCK_INVALID' });
    const app = createApplication({ dataDir: dir, provider: provider(), applicationLock: lease });
    assert.throws(() => claimApplicationLock(dir, lease), { code: 'APP_LOCK_INVALID' });
    lease.release(); assert.throws(() => acquireApplicationLock(dir), { code: 'APP_DATA_DIR_BUSY' }); await app.close();
    assert.throws(() => claimApplicationLock(dir, lease), { code: 'APP_LOCK_INVALID' });
  });

  test('constructor rollback retains its lock until the created control plane has stopped', async t => {
    const dir = await directory(t), services = createServices({ dataDir: dir }), originalClose = services.close;
    const { writeFile } = await import('node:fs/promises'); await writeFile(path.join(dir, 'knowledgebase.sqlite'), 'invalid SQLite fixture');
    let releaseClose, closeStarted = false;
    const closing = new Promise(resolve => { releaseClose = resolve; });
    services.close = async () => { closeStarted = true; await closing; await originalClose(); };
    assert.throws(() => createApplication({ dataDir: dir, provider: provider(), services }), /database/);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(closeStarted, true);
    assert.throws(() => acquireApplicationLock(dir), { code: 'APP_DATA_DIR_BUSY' });
    releaseClose(); await new Promise(resolve => setImmediate(resolve)); acquireApplicationLock(dir).release();
  });

  test('evaluation cleanup failure still stops platform services before releasing the directory', async t => {
    const dir = await directory(t), services = createServices({ dataDir: dir }), originalClose = services.close; let stopped = false;
    services.close = async () => { await originalClose(); stopped = true; };
    const app = createApplication({ dataDir: dir, provider: provider(), services, evaluationJobs: { close: () => { throw new Error('Expected evaluation close failure'); } } });
    await assert.rejects(app.close(), /Expected evaluation close failure/); assert.equal(stopped, true);
    acquireApplicationLock(dir).release();
  });

  test('a real journal write conflict still stops every service before directory ownership is released', async t => {
    const dir = await directory(t), services = createServices({ dataDir: dir }), originalClose = services.close;
    let stopped = false, evaluationStopped = false;
    services.close = async () => { await originalClose(); stopped = true; };
    const app = createApplication({ dataDir: dir, provider: provider(), services, evaluationJobs: { close: () => { evaluationStopped = true; } } });
    const writer = new DatabaseSync(path.join(dir, 'eval-trace.sqlite'));
    writer.prepare('INSERT INTO platform_journal(owner,method,payload) VALUES(?,?,?)').run('fixture-owner','recordSession',JSON.stringify({id:'fixture-session',name:'Queued shutdown fact'}));
    writer.exec('BEGIN IMMEDIATE');
    try { await assert.rejects(app.close(), /database is locked/); }
    finally { writer.exec('ROLLBACK'); writer.close(); }
    assert.equal(stopped, true); assert.equal(evaluationStopped, true);
    acquireApplicationLock(dir).release();
  });

  test('the lock refuses a symlink instead of opening another file', async t => {
    const dir = await directory(t), target = path.join(dir, 'outside.sqlite');
    const { writeFile, readFile } = await import('node:fs/promises'); await writeFile(target, 'unchanged fixture');
    await symlink(target, path.join(dir, 'application-lock.sqlite'));
    assert.throws(() => acquireApplicationLock(dir), { code: 'APP_LOCK_FILE_INVALID' });
    assert.equal(await readFile(target, 'utf8'), 'unchanged fixture');
  });
}
