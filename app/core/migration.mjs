import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { installRequests } from './request-store.mjs';
import { backfill } from './legacy.mjs';

import { hasTable, transaction } from './sql.mjs';

// Called under the application lock, before even the legacy CREATE/ALTER statements.
// VACUUM INTO takes a consistent snapshot including committed WAL pages.
export function backupBeforeUpgrade(db, dataDir) {
  if (hasTable(db, 'schema_migrations') && db.prepare('SELECT 1 FROM schema_migrations WHERE version=2').get()) return;
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()) return;
  const dir = mkdtempSync(join(dataDir, '.upgrade-'));
  const snapshot = join(dir, 'snapshot.sqlite');
  try {
    db.prepare('VACUUM INTO ?').run(snapshot);
    chmodSync(snapshot, 0o600);
    const target = join(dataDir, 'eval-trace.sqlite.pre-v2.bak');
    try { linkSync(snapshot, target); }
    catch (error) {
      // Preserve the first backup if a previous upgrade was interrupted.
      if (error.code !== 'EEXIST') throw error;
      linkSync(snapshot, target + '.' + dir.split('.upgrade-').at(-1));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function installPinning(db) {
  const sources = [
    ['dataset_items', 'source_trace_id'], ['trials', 'trace_id'],
    ['review_queue', 'trace_id'], ['review_queue', 'other_trace_id'],
  ];
  if (hasTable(db, 'triage')) sources.push(['triage', 'trace_id']);
  const pinned = sources.map(([table, column]) =>
    `EXISTS(SELECT 1 FROM ${table} WHERE ${column}=traces.trace_id${table==='review_queue'||table==='triage' ? " AND status IN ('pending','in_review','second_review')" : ''})`
  ).join(' OR ');
  if (hasTable(db, 'triage')) db.exec('CREATE INDEX IF NOT EXISTS idx_triage_trace ON triage(trace_id,status)');
  for (const [table, column] of sources) {
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const ids = (action === 'UPDATE' ? ['old','new'] : [action === 'INSERT' ? 'new' : 'old'])
        .map(row => row + '.' + column).join(',');
      db.exec(`DROP TRIGGER IF EXISTS pin_${table}_${column}_${action};
        CREATE TRIGGER pin_${table}_${column}_${action} AFTER ${action} ON ${table}
        BEGIN UPDATE traces SET pinned=(${pinned}) WHERE trace_id IN (${ids}); END;`);
    }
  }
  db.exec(`DROP TRIGGER IF EXISTS pin_preexisting;
    CREATE TRIGGER pin_preexisting AFTER INSERT ON traces BEGIN
    UPDATE traces SET pinned=1 WHERE trace_id=new.trace_id AND (${pinned}); END;`);
}

export function migrate(db, redactor) {
  if (hasTable(db,'schema_migrations')) {
    const latest = db.prepare('SELECT max(version) AS version FROM schema_migrations').get().version;
    if (latest > 2) throw new Error('Unsupported newer database version');
    if (latest === 2) {
      if (!hasTable(db,'trace_requests')||!hasTable(db,'trial_executions')) transaction(db,()=>installRequests(db));
      // The first writer may have been an offline CLI without the runtime tables.
      if (hasTable(db,'triage') && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pin_triage_trace_id_INSERT'").get()) {
        transaction(db,()=>installPinning(db));
      }
      return;
    }
  }
  transaction(db, () => {
    db.exec(readFileSync(new URL('./v2.sql', import.meta.url), 'utf8'));
    installPinning(db);
    installRequests(db);
    backfill(db, redactor);
    db.prepare('INSERT INTO schema_migrations VALUES(2,?)').run(Date.now());
  });
}
