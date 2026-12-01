import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { randomUUID, randomBytes, scryptSync } from 'node:crypto';
import path from 'node:path';

const args = process.argv.slice(2);
const allowed = new Set(['--username', '--role', '--data-dir', '--replace']);
for (let index = 0; index < args.length; index++) { if (!allowed.has(args[index])) throw new Error('Unknown provisioning option'); if (args[index] !== '--replace') index++; }
const get = (name, fallback) => { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]; };
const username = get('--username'), role = get('--role', 'user'), dataDir = path.resolve(get('--data-dir', '.data'));
if (!/^[a-z][a-z0-9_-]{0,79}$/.test(username || '') || !['user', 'admin'].includes(role)) throw new Error('A valid --username and user/admin --role are required');
let password = ''; for await (const chunk of process.stdin) { password += chunk; if (password.length > 514) throw new Error('Password is too long'); }
password = password.replace(/\r?\n$/, '');
if (password.length < 16 || password.length > 512 || password === 'local-demo') throw new Error('Read a password of16..512 characters from stdin');
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const file = path.join(dataDir, 'eval-trace.sqlite'), db = new DatabaseSync(file); chmodSync(file, 0o600);
try {
  db.exec('CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,role TEXT NOT NULL,salt TEXT NOT NULL,password_hash TEXT NOT NULL)');
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  const existing = db.prepare('SELECT id FROM users WHERE username=?').get(username);
  if (existing && !args.includes('--replace')) throw new Error('User exists; use --replace to rotate credentials while retaining data');
  const salt = randomBytes(16).toString('hex'), digest = scryptSync(password, salt, 32).toString('hex');
  if (existing) db.prepare('UPDATE users SET role=?,salt=?,password_hash=? WHERE id=?').run(role, salt, digest, existing.id);
  else db.prepare('INSERT INTO users VALUES(?,?,?,?,?)').run(randomUUID(), username, role, salt, digest);
  if (existing && db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tokens'").get()) db.prepare('DELETE FROM tokens WHERE user_id=?').run(existing.id);
  db.exec('COMMIT');
  console.log(`Provisioned ${username} (${role}); existing user IDs and session data were preserved.`);
} catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; } finally { db.close(); }
