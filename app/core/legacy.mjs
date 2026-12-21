import { hash, json, parse } from './contracts.mjs';
import { hasTable } from './sql.mjs';
import { storeTurn } from './trace-store.mjs';

// Keep subsequent gate transitions visible alongside runs imported at upgrade.
// The job driver retains its own durable queue and redacted result receipts.
export function trackGateJobs(db) {
  if (!hasTable(db,'evaluation_jobs')) return;
  for (const action of ['INSERT','UPDATE']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS experiment_job_${action} AFTER ${action} ON evaluation_jobs BEGIN
      INSERT INTO experiments(id,name,provenance,status,summary_json,config_json,created_by,created_ms,updated_ms)
      VALUES('job:'||new.id,new.stage,'quality-gate',new.status,
        json_object('stage',new.stage,'source',json_extract(new.result_json,'$.source'),'reasonCodes',json(new.reason_json)),
        '{"origin":"gate"}','system',new.created_ms,new.updated_ms)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,summary_json=excluded.summary_json,updated_ms=excluded.updated_ms;
      END;`);
  }
}

// Keep legacy rows intact. A summarized result is a single aggregate observation,
// never k fabricated independent runs or a new human decision.
export function importLegacyRun(db, row, redactor) {
  const id = 'v02:' + row.id;
  const summary = redactor.object(parse(row.summary_json, {}));
  const items = redactor.object(parse(row.cases_json, []));
  const inserted = db.prepare(`INSERT OR IGNORE INTO experiments(id,name,dataset_sha256,agent_id,agent_version,agent_hash,
    provider,provenance,repeat_k,status,summary_json,config_json,created_by,created_ms,updated_ms)
    VALUES(?,?,?,?,?,?,?,?,?,'completed',?,?,'migration',?,?)`).run(
      id, redactor.text(row.label), row.dataset_sha256, redactor.text(row.agent_id), redactor.text(row.variant),
      row.git_ref, redactor.text(row.provider), row.provenance, row.repeat_k, json(summary), json({ legacy: true, datasetId: row.dataset_id }),
      row.created_ms, row.created_ms);
  if (!inserted.changes || !Array.isArray(items)) return;
  const insert = db.prepare(`INSERT INTO trials(id,experiment_id,item_key,trial_index,status,passed,elapsed_ms,cost_amount,cost_currency,result_json)
    VALUES(?,?,?,?,'aggregate',?,?,?,?,?)`);
  for (const [index,item] of items.entries()) {
    if (!item) continue;
    insert.run(hash(json([id,index])), id, String(item.id ?? index), 0,
      typeof item.passed === 'boolean' ? Number(item.passed) : null, item.elapsedMs ?? null,
      item.usage?.estimatedCost ?? null,item.usage?.currency ?? null,json(item));
  }
}

export function importReviewedCase(db, row, redactor) {
  const record = redactor.object(parse(row.case_json));
  if (!record) return;
  const created = Number.isSafeInteger(record.createdAt) ? record.createdAt : Date.now();
  const split = record.verdict === 0 || record.verdict === false ? 'regression' : 'capability';
  const datasetId = 'v02-' + split;
  db.prepare(`INSERT OR IGNORE INTO datasets(id,slug,name,description,kind,created_ms,updated_ms)
    VALUES(?,?,?,'v0.2',?,?,?)`).run(datasetId,datasetId,'v0.2 · ' + split,split,created,created);
  const traceId = db.prepare('SELECT trace_id FROM traces WHERE trace_id=?').get(row.trace_id ?? null)?.trace_id;
  db.prepare(`INSERT OR IGNORE INTO dataset_items(id,dataset_id,item_key,split,input_json,expected_json,assertions_json,
    source_trace_id,tdd_status,status,created_ms) VALUES(?,?,?,?,?,?,?,?,?,'reviewed',?)`)
    .run('v02:' + row.id, datasetId, row.id, split, json(record.input ?? ''), json(record.correctedOutput ?? null),
      json(record.assertionSpec ?? {}), traceId ?? null, row.tdd_status ?? 'unverified', created);
}

export function backfill(db, redactor) {
  if (hasTable(db,'turns')) {
    for (const row of db.prepare('SELECT * FROM turns ORDER BY rowid').iterate()) storeTurn(db,row,redactor);
  }
  if (hasTable(db,'eval_run_records')) {
    for (const row of db.prepare('SELECT * FROM eval_run_records ORDER BY rowid').iterate()) importLegacyRun(db,row,redactor);
  }
  if (hasTable(db,'evaluation_jobs')) {
    const insert = db.prepare(`INSERT OR IGNORE INTO experiments(id,name,provenance,status,summary_json,created_by,created_ms,updated_ms)
      VALUES(?,?,'legacy-job',?,?,'migration',?,?)`);
    for (const row of db.prepare('SELECT * FROM evaluation_jobs').iterate()) {
      insert.run('job:' + row.id,row.stage,row.status,json(redactor.object(parse(row.result_json,{}))),row.created_ms,row.updated_ms);
    }
  }
  if (hasTable(db,'cases') && hasTable(db,'triage')) {
    for (const row of db.prepare('SELECT c.*,q.trace_id FROM cases c JOIN triage q ON q.id=c.queue_id').iterate()) {
      importReviewedCase(db,row,redactor);
    }
    db.exec(`INSERT INTO review_queue(id,trace_id,status,created_by,created_ms)
      SELECT 'triage:'||q.id,t.trace_id,'pending',q.owner_id,q.created_ms
      FROM triage q JOIN traces t ON t.trace_id=q.trace_id AND t.owner_id=q.owner_id WHERE q.status='pending'`);
  }
}
