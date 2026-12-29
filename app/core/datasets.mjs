import { randomUUID } from 'node:crypto';
import { digest } from '../eval/validation.mjs';
import { assertSafeExport } from '../eval/dataset-export.mjs';
import { evaluateL1Assertions } from '../eval/l1-assertions.mjs';
import { verifyCaseRedGreen } from '../eval/tdd-verify.mjs';
import { decode, isObject, json, paging, parse, reject, requireValue, textField } from './contracts.mjs';
import { transaction } from './sql.mjs';
import { replayInput, sourceExample } from './replay-input.mjs';
import { reviewUndoMs } from './reviewed-regressions.mjs';

const splits = ['regression','capability','train','dev','test'];
const kinds = ['regression','capability','calibration','mixed'];
const itemFields = ['itemKey','split','tier','caseType','tags','input','expected','assertions','sourceTraceId','sourceSpanId','tddStatus','status'];

export function protectVersions(db) {
  db.exec(`CREATE TRIGGER IF NOT EXISTS dataset_no_update BEFORE UPDATE ON dataset_versions WHEN old.frozen=1
      BEGIN SELECT RAISE(ABORT,'VERSION_FROZEN'); END;
    CREATE TRIGGER IF NOT EXISTS dataset_no_delete BEFORE DELETE ON dataset_versions WHEN old.frozen=1
      BEGIN SELECT RAISE(ABORT,'VERSION_FROZEN'); END;
    CREATE TRIGGER IF NOT EXISTS snapshot_no_update BEFORE UPDATE ON dataset_items WHEN old.version_id IS NOT NULL OR new.version_id IS NOT NULL
      BEGIN SELECT RAISE(ABORT,'VERSION_FROZEN'); END;
    CREATE TRIGGER IF NOT EXISTS snapshot_no_delete BEFORE DELETE ON dataset_items WHEN old.version_id IS NOT NULL
      BEGIN SELECT RAISE(ABORT,'VERSION_FROZEN'); END;
    CREATE TRIGGER IF NOT EXISTS snapshot_no_insert BEFORE INSERT ON dataset_items
      WHEN (SELECT frozen FROM dataset_versions WHERE id=new.version_id)=1
      BEGIN SELECT RAISE(ABORT,'VERSION_FROZEN'); END;`);
}

function validateDataset(input) {
  const name = textField(input.name,120), slug = textField(input.slug ?? randomUUID(),96);
  requireValue(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(slug),'INVALID_SLUG');
  const description = input.description ?? '', kind = input.kind ?? 'mixed';
  requireValue(kinds.includes(kind) && typeof description === 'string' && description.length <= 2048,'INVALID_DATASET');
  return { name,slug,description,kind };
}

export function createDataset(db, input) {
  const {name,slug,description,kind} = validateDataset(input);
  const id = randomUUID(), now = Date.now();
  if (db.prepare('SELECT 1 FROM datasets WHERE slug=?').get(slug)) reject(409,'DATASET_EXISTS');
  db.prepare('INSERT INTO datasets(id,slug,name,description,kind,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?)')
    .run(id,slug,name,description,kind,now,now);
  return dataset(db,id);
}

function dataset(db,id) {
  const row = db.prepare(`SELECT d.*,(SELECT count(*) FROM dataset_items WHERE dataset_id=d.id AND version_id IS NULL) AS item_count
    FROM datasets d WHERE d.id=?`).get(id);
  if (!row) reject(404,'DATASET_NOT_FOUND');
  const versions = db.prepare('SELECT * FROM dataset_versions WHERE dataset_id=? ORDER BY version DESC').all(id).map(decode);
  return { ...decode(row),versions };
}

function requireSource(db,traceId,spanId,conversation) {
  if (!traceId) { requireValue(!spanId,'TRACE_REQUIRED'); return null; }
  requireValue(typeof traceId === 'string' && (!spanId || typeof spanId === 'string'),'INVALID_SOURCE');
  if (conversation) return sourceExample(db,traceId,spanId,conversation);
  const row = spanId ? db.prepare('SELECT 1 FROM spans WHERE trace_id=? AND span_id=?').get(traceId,spanId)
    : db.prepare('SELECT 1 FROM traces WHERE trace_id=?').get(traceId);
  if (!row) reject(404,'SOURCE_NOT_FOUND');
  return row;
}

export function verifyItem(input) {
  const spec = input.assertions ?? input.assertionSpec;
  requireValue(isObject(spec) && Object.keys(spec).length,'ASSERTION_REQUIRED');
  const expected = input.expected;
  const correctedOutput = input.correctedOutput ?? expected?.correctedOutput ?? (typeof expected === 'string' ? expected : '');
  const failedOutput = input.failedOutput ?? expected?.failedOutput;
  requireValue(typeof failedOutput === 'string' && typeof correctedOutput === 'string' && failedOutput !== correctedOutput,'TWO_EXAMPLES_REQUIRED');
  return verifyCaseRedGreen({ assertionSpec:spec, candidateOutput:failedOutput, correctedOutput,
    input:typeof input.input === 'string' ? {text:input.input} : input.input }, {
    failedTools:input.failedTools,correctedTools:input.correctedTools,failedStatus:input.failedStatus,correctedStatus:input.correctedStatus,
  });
}

function cleanItem(db,data,kind,fromTrace,conversation) {
  requireValue(isObject(data),'INVALID_ITEM');
  const sourceTraceId = data.sourceTraceId ?? data.traceId ?? null, sourceSpanId = data.sourceSpanId ?? data.spanId ?? null;
  const example = requireSource(db,sourceTraceId,sourceSpanId,conversation);
  if (fromTrace && !example) reject(400,'TRACE_REQUIRED');
  const itemKey = textField(data.itemKey ?? data.key ?? randomUUID(),160);
  const split = data.split ?? ({capability:'capability',calibration:'dev'})[kind] ?? 'regression';
  requireValue(splits.includes(split),'INVALID_SPLIT');
  const input = data.input ?? data.prompt ?? example?.input;
  requireValue(input != null && (typeof input !== 'string' || input.trim()) && Buffer.byteLength(json(input)) <= 131072,'INVALID_INPUT');
  const expected = data.expected ?? (example ? {failedOutput:example.failedOutput} : null);
  const tags = data.tags ?? [];
  requireValue(Array.isArray(tags) && tags.length <= 32 && tags.every(t => typeof t === 'string' && t.length <= 120),'INVALID_TAGS');
  const assertions = data.assertions ?? data.assertionSpec ?? data.l1Assertions ?? {};
  requireValue(isObject(assertions) && json(assertions).length <= 32768 && json(expected).length <= 131072,'INVALID_ASSERTIONS');
  if (Object.keys(assertions).length) {
    const checked = evaluateL1Assertions(assertions,{job:{status:'completed'}});
    if (checked.failures.some(f => /^(?:invalid |unsupported |assertionSpec)/.test(f))) reject(400,'INVALID_ASSERTIONS');
  }
  const tier = data.tier == null ? null : textField(data.tier,64);
  const caseType = data.caseType == null ? null : textField(data.caseType,80);
  const ready = expected?.failedOutput != null && expected?.correctedOutput != null && Object.keys(assertions).length;
  const tddStatus = ready ? (verifyItem({expected,assertions,input}).passed ? 'verified_red_green' : 'failed') : 'unverified';
  return { itemKey,split,tier,caseType,tags,input,expected,assertions,sourceTraceId,sourceSpanId,tddStatus,status:'draft' };
}

const insert = `INSERT INTO dataset_items(id,dataset_id,version_id,item_key,split,tier,case_type,tags_json,input_json,expected_json,
  assertions_json,source_trace_id,source_span_id,tdd_status,status,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
function values(item) {
  return [item.itemKey,item.split,item.tier,item.caseType,json(item.tags),json(item.input),json(item.expected),
    json(item.assertions),item.sourceTraceId,item.sourceSpanId,item.tddStatus,item.status];
}

const present=item=>({...item,replayable:!!replayInput(item.input)});

export function saveItem(db,ds,body,{ previous=null, fromTrace=false, reviewed=false, conversation }={}) {
  const item = cleanItem(db,previous ? { ...previous,...body } : body,ds.kind,fromTrace,conversation);
  const id = previous?.id ?? randomUUID(), now = Date.now();
  if (reviewed) item.status='reviewed';
  const conflicting = db.prepare('SELECT id FROM dataset_items WHERE dataset_id=? AND item_key=? AND version_id IS NULL').get(ds.id,item.itemKey);
  if (conflicting && conflicting.id !== id) reject(409,'ITEM_EXISTS');
  if (previous) {
    db.prepare(`UPDATE dataset_items SET item_key=?,split=?,tier=?,case_type=?,tags_json=?,input_json=?,expected_json=?,assertions_json=?,
      source_trace_id=?,source_span_id=?,tdd_status=?,status=? WHERE id=? AND version_id IS NULL`).run(...values(item),id);
  } else db.prepare(insert).run(id,ds.id,null,...values(item),now);
  db.prepare('UPDATE datasets SET updated_ms=? WHERE id=?').run(now,ds.id);
  return present(decode(db.prepare('SELECT * FROM dataset_items WHERE id=?').get(id)));
}

function protectUndo(db,datasetId,itemId=null) {
  const active=db.prepare(`SELECT 1 FROM dataset_items i JOIN review_decisions d
    ON d.id=json_extract(i.expected_json,'$.decisionId')
    WHERE i.dataset_id=? AND i.version_id IS NULL AND (i.id=? OR ? IS NULL)
    AND i.status='reviewed' AND d.status='confirmed' AND max(d.updated_ms,coalesce(
      (SELECT max(s.updated_ms) FROM review_decisions s WHERE s.queue_id=d.queue_id
        AND s.role='independent' AND s.status='confirmed'),0))>? LIMIT 1`)
    .get(datasetId,itemId,itemId,Date.now()-reviewUndoMs);
  if (active) reject(409,'REVIEW_UNDO_PENDING');
}

export function freeze(db, datasetId, createdBy, notes='') {
  protectUndo(db,datasetId);
  const drafts = db.prepare('SELECT * FROM dataset_items WHERE dataset_id=? AND version_id IS NULL ORDER BY item_key').all(datasetId).map(decode);
  if (!drafts.length) reject(409,'DATASET_EMPTY');
  requireValue(typeof notes === 'string' && notes.length <= 1024,'INVALID_NOTES');
  const counts = {}, seen = new Map();
  const snapshots = drafts.map(item => {
    counts[item.split] = (counts[item.split] ?? 0)+1;
    const fingerprint = digest(item.input);
    if (seen.has(fingerprint) && seen.get(fingerprint) !== item.split) reject(409,'SPLIT_OVERLAP');
    seen.set(fingerprint,item.split);
    return Object.fromEntries(itemFields.map(k=>[k,item[k]]));
  });
  const sha = digest(snapshots);
  const version = db.prepare('SELECT coalesce(max(version),0)+1 AS n FROM dataset_versions WHERE dataset_id=?').get(datasetId).n;
  const id = randomUUID(), now = Date.now();
  db.prepare(`INSERT INTO dataset_versions(id,dataset_id,version,content_sha256,item_count,split_counts_json,frozen,notes,created_by,created_ms)
    VALUES(?,?,?,?,?,?,0,?,?,?)`).run(id,datasetId,version,sha,drafts.length,json(counts),notes,createdBy,now);
  const add = db.prepare(insert);
  for (const draft of drafts) add.run(randomUUID(),datasetId,id,...values(draft),now);
  db.prepare('UPDATE dataset_versions SET frozen=1 WHERE id=?').run(id);
  db.prepare('UPDATE datasets SET updated_ms=? WHERE id=?').run(now,datasetId);
  return decode(db.prepare('SELECT * FROM dataset_versions WHERE id=?').get(id));
}

function listItems(db,ds,params,all=false,version=null) {
  const versionId = version ?? params.get('versionId');
  if (versionId && !ds.versions.some(v=>v.id===versionId)) reject(404,'VERSION_NOT_FOUND');
  const args = [ds.id,versionId || null];
  let filter = ' FROM dataset_items WHERE dataset_id=? AND version_id IS ?';
  if (params.get('split')) { filter += ' AND split=?'; args.push(params.get('split')); }
  if (params.get('q')) { filter += " AND (instr(item_key,?)>0 OR instr(input_json,?)>0)"; args.push(params.get('q'),params.get('q')); }
  const total = db.prepare('SELECT count(*) AS n'+filter).get(...args).n;
  const { limit,offset } = all ? {limit:total,offset:0} : paging(params);
  const items = db.prepare('SELECT *'+filter+' ORDER BY item_key LIMIT ? OFFSET ?').all(...args,limit,offset).map(decode).map(present);
  return { items,total,limit,offset };
}

export async function datasetRoute({ db,user,url,route,read,redactor,platform,conversation }) {
  const params = url.searchParams, parts = url.pathname.split('/').slice(4);
  const [id,resource,sub,action] = parts;
  const method = route.split(' ')[0];
  if (route === 'GET /api/v1/datasets') {
    const {limit,offset} = paging(params);
    const kind = params.get('kind');
    const items = db.prepare(`SELECT d.*,(SELECT count(*) FROM dataset_items i WHERE i.dataset_id=d.id AND version_id IS NULL) AS item_count,
      (SELECT max(version) FROM dataset_versions v WHERE v.dataset_id=d.id) AS latest_version FROM datasets d
      WHERE (? IS NULL OR kind=?) ORDER BY updated_ms DESC,rowid DESC LIMIT ? OFFSET ?`).all(kind,kind,limit,offset).map(decode);
    return { items,limit,offset,total:db.prepare('SELECT count(*) n FROM datasets WHERE ? IS NULL OR kind=?').get(kind,kind).n };
  }
  if (user.role === 'key') reject(403,'INSUFFICIENT_SCOPE');
  const body = method === 'GET' || (method === 'DELETE' && sub) ? {} : redactor.object(await read());
  if (route === 'POST /api/v1/datasets') return transaction(db,()=>createDataset(db,body));
  if (route === 'POST /api/v1/datasets/verify') return verifyItem(body);
  const ds = dataset(db,id ?? '');
  if (!resource && method === 'GET') return ds;
  if (!resource && method === 'PATCH') {
    const item = validateDataset({...ds,...body});
    if (db.prepare('SELECT id FROM datasets WHERE slug=? AND id<>?').get(item.slug,id)) reject(409,'DATASET_EXISTS');
    db.prepare('UPDATE datasets SET name=?,slug=?,description=?,kind=?,updated_ms=? WHERE id=?')
      .run(item.name,item.slug,item.description,item.kind,Date.now(),id);
    return dataset(db,id);
  }
  if (resource==='versions' && !sub && method==='GET') return { items:ds.versions };
  if (resource==='versions' && !sub && method==='POST') return transaction(db,()=>{
    const version = freeze(db,id,user.id,body.notes);
    platform.audit(user.id,'dataset_version_frozen',{id,version:version.id,sha256:version.contentSha256});
    return version;
  });
  if ((resource==='export' || (resource==='versions' && action==='export')) && method==='GET') {
    const result = listItems(db,ds,params,true,sub);
    const items = result.items.map(item => redactor.object(Object.fromEntries(itemFields.map(k=>[k,item[k]]))));
    assertSafeExport(items,redactor);
    platform.audit(user.id,'dataset_exported',{id,items:items.length});
    if (params.get('format')==='jsonl') return { format:'jsonl',content:items.map(i=>json(i)).join('\n') + (items.length?'\n':'') };
    return { dataset:ds.slug, versionId:sub ?? params.get('versionId'),items };
  }
  if (resource==='items' && !sub && method==='GET') return listItems(db,ds,params);
  if (resource==='items' && sub==='verify' && method==='POST') return verifyItem(body);
  if (resource==='items' && method==='POST' && (!sub || sub==='from-trace')) {
    return transaction(db,()=>saveItem(db,ds,body,{fromTrace:sub==='from-trace',conversation}));
  }
  if (method==='POST' && (resource==='import' || (resource==='items' && sub==='import'))) {
    let rows = body.items;
    if (typeof body.content === 'string') {
      try {
        const parsed = parse(body.content);
        rows = parsed == null ? body.content.split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s)) : parsed.items ?? (Array.isArray(parsed)?parsed:[parsed]);
      } catch { reject(400,'INVALID_IMPORT'); }
    }
    requireValue(Array.isArray(rows) && rows.length && rows.length<=1000,'INVALID_IMPORT');
    return transaction(db,()=>({items:rows.map(row=>saveItem(db,ds,redactor.object(row),{conversation}))}));
  }
  if (resource==='items' && (method==='DELETE' || method==='PATCH' || (sub && method==='GET'))) {
    const itemId = textField(sub ?? body.id ?? params.get('id'));
    const previous = decode(db.prepare('SELECT * FROM dataset_items WHERE dataset_id=? AND id=?').get(id,itemId));
    if (!previous) reject(404,'ITEM_NOT_FOUND');
    if (method==='GET') return present(previous);
    if (previous.versionId) reject(409,'VERSION_FROZEN');
    return transaction(db,()=>{
      protectUndo(db,ds.id,itemId);
      if (method==='PATCH') return saveItem(db,ds,body,{previous,conversation,
        reviewed:previous.status==='reviewed' && Object.keys(body).every(k=>['split','id','tags'].includes(k))});
      db.prepare('DELETE FROM dataset_items WHERE id=?').run(itemId);
      db.prepare('UPDATE datasets SET updated_ms=? WHERE id=?').run(Date.now(),id);
      return {id:itemId,deleted:true};
    });
  }
  reject(404,'ROUTE_NOT_FOUND');
}
