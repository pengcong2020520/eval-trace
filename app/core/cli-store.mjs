import { createRedactor } from '../observability/redaction.mjs';
import { openDatabase } from '../data/sqlite-store.mjs';
import { acquireApplicationLock } from '../server/application-lock.mjs';
import { ensureComparisonSchema, importEvalRuns } from '../server/comparisons.mjs';
import { backupBeforeUpgrade, migrate } from './migration.mjs';
import { hasTable, transaction } from './sql.mjs';
import { storeReport } from './experiment-store.mjs';
import { importArtifact } from './calibration-store.mjs';

// A CLI may append to a running V2 server via WAL. Only the exclusive
// application-lock holder may initialize or migrate a database.
export function saveReport(directory,report,{ compatible=false }={}) {
  if (!directory) return null;
  let lease,db;
  try {
    try { lease=acquireApplicationLock(directory); }
    catch (error) { if (error.code !== 'APP_DATA_DIR_BUSY') throw error; }
    db=openDatabase(directory);
    const redactor=createRedactor({secrets:[process.env.EVAL_JUDGE_API_KEY,process.env.AGENT_GATEWAY_KEY,
      process.env.EVAL_TRACE_INGEST_KEY,process.env.APP_ADMIN_PASSWORD].filter(Boolean)});
    if (lease) {
      backupBeforeUpgrade(db,directory);
      migrate(db,redactor);
      if (compatible) ensureComparisonSchema(db);
    } else if (!hasTable(db,'schema_migrations') || db.prepare('SELECT max(version) v FROM schema_migrations').get().v !== 2) {
      throw Object.assign(new Error('Start the V1 server before saving runs.'),{code:'APP_DATA_DIR_BUSY'});
    }
    return transaction(db,()=>{
      if (report.kind==='judge-calibration') return importArtifact(db,report,{userId:'cli',redactor,trusted:true});
      const saved = storeReport(db,report,{userId:'cli',redactor,trusted:true});
      if (!compatible) return saved;
      const previous = importEvalRuns(db,null,{id:'cli',role:'admin'},report);
      return { ...previous,experiments:saved };
    });
  } finally { db?.close(); lease?.release(); }
}
