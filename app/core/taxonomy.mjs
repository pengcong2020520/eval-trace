import { randomUUID } from 'node:crypto';
import { checkTheoreticalSaturation } from '../server/triage.mjs';
import { decode, reject, requireValue, textField } from './contracts.mjs';
import { transaction } from './sql.mjs';

export function activeFailure(db, id) {
  return typeof id === 'string' && Boolean(db.prepare('SELECT 1 FROM failure_taxonomy WHERE id=? AND merged_into IS NULL').get(id));
}

// v0.2 required a reviewed case for every entry. A category edit resets the
// trailing window but is not a review and has no human verdict.
export function upgradeSaturation(db) {
  if (db.prepare('PRAGMA table_info(saturation_log)').all().some(c => c.name === 'decision_id')) return;
  transaction(db, () => {
    db.exec(`ALTER TABLE saturation_log RENAME TO old_saturation_log;
      CREATE TABLE saturation_log(
        id TEXT PRIMARY KEY, case_id TEXT UNIQUE REFERENCES cases, queue_id TEXT REFERENCES triage,
        reviewer_id TEXT NOT NULL, review_mode TEXT NOT NULL, verdict INTEGER, primary_failure TEXT,
        added_new_category INTEGER NOT NULL DEFAULT 0, modified_category_boundary INTEGER NOT NULL DEFAULT 0,
        created_ms INTEGER NOT NULL, decision_id TEXT UNIQUE REFERENCES review_decisions ON DELETE CASCADE
      );
      INSERT INTO saturation_log SELECT *,NULL FROM old_saturation_log ORDER BY rowid;
      DROP TABLE old_saturation_log;`);
  });
}

export function taxonomy(db) {
  const items = db.prepare('SELECT * FROM failure_taxonomy ORDER BY length(id),id').all().map(decode);
  const audit = db.prepare('SELECT review_mode,added_new_category,modified_category_boundary FROM saturation_log ORDER BY created_ms,rowid').all();
  return { items, saturation: checkTheoreticalSaturation(audit) };
}

export async function taxonomyRoute({ db, route, user, platform, read, redactor }) {
  if (route === 'GET /api/v1/taxonomy') return taxonomy(db);
  const match = /^(POST|PATCH) \/api\/v1\/taxonomy(?:\/(F[1-9]\d{0,14}))?$/.exec(route);
  if (!match) reject(404,'ROUTE_NOT_FOUND');
  const input = redactor.object(await read());
  return transaction(db, () => {
    const added = match[1] === 'POST';
    const id = match[2] ?? input.id ?? (added ? 'F' + db.prepare('SELECT max(CAST(substr(id,2) AS INTEGER))+1 n FROM failure_taxonomy').get().n : null);
    requireValue(typeof id === 'string' && /^F[1-9]\d{0,14}$/.test(id) && (!input.id || id === input.id),'INVALID_FAILURE_ID');
    const before = db.prepare('SELECT * FROM failure_taxonomy WHERE id=?').get(id);
    if (added && before) reject(409,'FAILURE_ID_EXISTS');
    if (!added && (!before || before.merged_into)) reject(404,'CATEGORY_NOT_ACTIVE');
    const name = textField(input.name ?? before?.name, 128);
    const description = input.description ?? before?.description ?? '';
    requireValue(typeof description === 'string' && description.length <= 2048);
    const target = input.mergeInto ?? null;
    const time = Date.now();
    if (target !== null) requireValue(!added && target !== id && activeFailure(db,target),'INVALID_MERGE_TARGET');
    if (added) db.prepare('INSERT INTO failure_taxonomy(id,name,description,updated_ms) VALUES(?,?,?,?)').run(id,name,description,time);
    else {
      if (!target && name === before.name && description === before.description) return taxonomy(db);
      db.prepare('UPDATE failure_taxonomy SET name=?,description=?,merged_into=?,updated_ms=? WHERE id=?').run(name,description,target,time,id);
      // Keep original human labels for audit. Resolve earlier aliases in a single hop.
      if (target) db.prepare('UPDATE failure_taxonomy SET merged_into=? WHERE merged_into=?').run(target,id);
    }
    db.prepare(`INSERT INTO saturation_log(id,reviewer_id,review_mode,primary_failure,added_new_category,modified_category_boundary,created_ms)
      VALUES(?,?,'taxonomy',?,?,?,?)`).run(randomUUID(),user.id,id,Number(added),Number(!added),time);
    platform.audit(user.id,'taxonomy_changed',{ id,name,description,target,added });
    return taxonomy(db);
  });
}
