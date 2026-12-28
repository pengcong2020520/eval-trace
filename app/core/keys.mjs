import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { decode, hash, integer, json, parse, reject, requireValue, textField } from './contracts.mjs';
import { transaction } from './sql.mjs';

const scopes = new Set(['traces:write','experiments:write','read']);
const visible = 'id,name,prefix,scopes_json,created_by,last_used_ms,expires_ms,revoked_ms,created_ms';

export function traceConfig(env) {
  const secret = env.EVAL_TRACE_INGEST_KEY;
  if (secret !== undefined && (typeof secret !== 'string' || secret.length < 24 || secret.length > 512 || /\s/.test(secret))) {
    throw new Error('EVAL_TRACE_INGEST_KEY requires 24 to 512 characters without whitespace');
  }
  return {
    digest: secret ? hash(secret) : null,
    days: integer(env.EVAL_TRACE_RETENTION_DAYS, 30, 1, 36500),
    max: integer(env.EVAL_TRACE_MAX_TRACES, 50000, 1, 10000000),
  };
}

function requiredScope(route) {
  if (route === 'POST /v1/traces' || route === 'POST /api/v1/traces' ||
      /^POST \/api\/v1\/traces\/[^/]+\/evaluation$/.test(route)) return 'traces:write';
  if (route === 'GET /api/v1/diagnostics' || /^POST \/api\/v1\/traces\/[^/]+\/replay$/.test(route)) return 'read';
  if (route === 'POST /api/v1/experiments') return 'experiments:write';
  if (/^GET \/api\/v1\/(?:traces|experiments|datasets)(?:\/|$)/.test(route)) return 'read';
  return null;
}

export function principal(db, req, route, authenticate, config) {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!token) reject(401,'UNAUTHENTICATED');
  const digest = hash(token);
  const scope = requiredScope(route);
  if (config.digest && timingSafeEqual(Buffer.from(config.digest),Buffer.from(digest))) {
    if (scope !== 'traces:write') reject(403,'INSUFFICIENT_SCOPE');
    return { role: 'key', id: 'key:environment', scope };
  }
  if (!token.startsWith('etk_')) return authenticate(req);
  const key = db.prepare('SELECT * FROM api_keys WHERE key_hash=? AND revoked_ms IS NULL AND (expires_ms IS NULL OR expires_ms>?)')
    .get(digest,Date.now());
  if (!key) reject(401,'UNAUTHENTICATED');
  if (!scope || !parse(key.scopes_json,[]).includes(scope)) reject(403,'INSUFFICIENT_SCOPE');
  db.prepare('UPDATE api_keys SET last_used_ms=? WHERE id=?').run(Date.now(), key.id);
  return { role: 'key', id: 'key:' + key.id, scope };
}

export async function manageKeys({ db, route, user, platform, read, redactor }) {
  if (user.role !== 'admin') reject(403,'ADMIN_REQUIRED');
  if (route === 'GET /api/v1/keys') {
    return { items: db.prepare(`SELECT ${visible} FROM api_keys ORDER BY created_ms DESC`).all().map(decode) };
  }
  if (route === 'POST /api/v1/keys') {
    const input = await read();
    const name = redactor.text(textField(input.name,100));
    requireValue(Array.isArray(input.scopes) && input.scopes.length && input.scopes.every(scope => scopes.has(scope)), 'INVALID_SCOPES');
    const chosen = [...new Set(input.scopes)];
    const expires = integer(input.expiresMs,null,Date.now()+1,Number.MAX_SAFE_INTEGER);
    const secret = 'etk_' + randomBytes(32).toString('hex');
    const id = randomUUID();
    return transaction(db, () => {
      db.prepare('INSERT INTO api_keys(id,name,prefix,key_hash,scopes_json,created_by,expires_ms,created_ms) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,name,secret.slice(0,10),hash(secret),json(chosen),user.id,expires,Date.now());
      platform.audit(user.id,'api_key_created',{id,scopes:chosen});
      return { ...decode(db.prepare(`SELECT ${visible} FROM api_keys WHERE id=?`).get(id)), secret };
    });
  }
  if (route.startsWith('DELETE /api/v1/keys/')) {
    const id = route.slice('DELETE /api/v1/keys/'.length);
    return transaction(db, () => {
      const result = db.prepare('UPDATE api_keys SET revoked_ms=? WHERE id=? AND revoked_ms IS NULL').run(Date.now(),id);
      if (!result.changes) reject(404,'KEY_NOT_FOUND');
      platform.audit(user.id,'api_key_revoked',{id});
      return { id, revoked: true };
    });
  }
  reject(404,'ROUTE_NOT_FOUND');
}
