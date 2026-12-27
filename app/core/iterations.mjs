import {decode,hash,isObject,json,reject,requireValue,textField} from './contracts.mjs';
import {transaction} from './sql.mjs';
import {compareVersions} from './regression-evidence.mjs';
import {currentRepair} from './repair-runner.mjs';
import {compareBuild,releaseEvidence} from './iteration-evidence.mjs';

export function initIterations(db){
  db.exec(`CREATE TABLE IF NOT EXISTS iteration_events(
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,trace_id TEXT NOT NULL REFERENCES badcase_index ON DELETE CASCADE,
    binding TEXT NOT NULL,trial_id TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,
    note TEXT NOT NULL,created_ms INTEGER NOT NULL,version TEXT,agent_hash TEXT,release_seq INTEGER);
    CREATE INDEX IF NOT EXISTS iteration_history ON iteration_events(trace_id,sequence);`);
}

function stageOf(trace,output,locked,decision,stale,comparison,release){
  if(release?.state==='rolled_back')return 'rolled_back';
  if(trace.state==='reopened'||comparison?.recurrence)return 'reopened';
  if(stale)return 'stale';
  if(trace.state==='dismissed')return 'dismissed';
  if(!trace.regressionId)return trace.state;
  if(!output?.approved)return 'evidence_required';
  if(locked)return 'undo_pending';
  if(decision?.action==='reject')return 'rejected';
  if(decision?.action==='adopt')return 'adopted';
  if(decision?.action!=='track')return output.trials.some(t=>t.status==='ready_for_review')?'awaiting_decision':'evidence_required';
  if(!comparison?.observed)return 'awaiting_build';
  if(!comparison.verified)return 'verifying';
  if(release.state==='incomplete_release')return 'incomplete_release';
  if(release.state==='unlinked'||release.state==='superseded')return 'awaiting_release';
  if(release.mode==='fixture-drill')return release.state==='full'?'drill_complete':'drill';
  if(release.mode!=='live')return 'local_only';
  return release.state==='full'?'monitoring':'rollout';
}

function reviewLock(db,id){
  const row=db.prepare(`SELECT s.updated_ms FROM badcase_index b
    JOIN review_queue q ON q.id=b.queue_id AND q.status='confirmed'
    JOIN review_decisions p ON p.queue_id=q.id AND p.role='primary'
    JOIN review_decisions s ON s.queue_id=q.id AND s.role='independent'
    WHERE b.trace_id=? AND p.verdict='fail' AND s.verdict=p.verdict AND p.reviewer_id<>s.reviewer_id
    AND s.status='confirmed' AND p.status='confirmed' AND json_extract(p.data_json,'$.regressionId')=b.regression_id`).get(id);
  return !row||row.updated_ms>Date.now()-5000;
}

export function iteration(db,id){
  const current=currentRepair(db,id),{trace,binding}=current,output=current.job?.output;
  const history=db.prepare(`SELECT sequence,action,actor,note,created_ms,version,agent_hash,release_seq,binding,trial_id
    FROM iteration_events WHERE trace_id=? ORDER BY sequence DESC LIMIT 50`).all(id).map(decode);
  const last=history[0],decision=last?.action==='withdraw'?null:last;
  const trial=output?.trials.find(t=>t.id===decision?.trialId);
  const locked=!!trace.regressionId&&reviewLock(db,id);
  const stale=!!decision&&(binding!==decision.binding||!trial||!output.approved||
    (decision.action!=='reject'&&trial.status!=='ready_for_review'));
  const target=decision?.action==='track'?decision:null;
  const comparison=target&&!stale?compareBuild(db,current,trial,target):null;
  const release=target?releaseEvidence(db,trace,target):null;
  const stage=last?.action==='withdraw'&&last.binding===binding?'withdrawn':
    stageOf(trace,output,locked,decision,stale,comparison,release);
  const actions=[];
  if(decision&&(!release?.history.length||release.state==='rolled_back'||release.state==='superseded'||stale))
    actions.push('withdraw');
  if(!locked&&output?.approved&&!stale&&trace.state!=='reopened'){
    if(!decision&&output.trials.length){
      if(output.trials.some(t=>t.status==='ready_for_review'))actions.push('adopt');
      actions.push('reject');
    }
    if(decision?.action==='adopt'&&trial.status==='ready_for_review')actions.push('track');
  }
  const revision=hash(json([id,trace.state,binding,locked,last?.sequence,stage,comparison,release]));
  return {traceId:id,stage,revision,binding,baseVersion:trace.agentVersion,baseHash:trace.agentHash,
    agentId:trace.agentId,actions,decision,history,comparison,release,stale,
    trials:output?.trials.map(t=>({id:t.id,patch:t.patch,status:t.status}))??[]};
}

// A verified request can still have an outstanding rollout. A rolled-back
// candidate must reopen even when a different revision has passed the test.
export function issueProgress(db,row){
  if(!row.tracked)return;
  const result=iteration(db,row.traceId);
  row.iteration=result.stage;
  if(['rolled_back','reopened'].includes(result.stage))row.state='reopened';
  else if(row.state==='verified'&&result.stage!=='monitoring')row.state='waiting';
}

export function issueRepairs(db,rows){
  const changes=new Set(),recovered=new Set(),examples=new Set(),regressed=new Set();
  let stale=0;
  for(const row of rows){
    if(!row.active)continue;
    const current=currentRepair(db,row.traceId);
    if(!current.job){stale++;continue;}
    const {trace}=current;
    for(const t of current.job.output.trials){
      const {operator,component,field,from,to}=t.patch;
      changes.add(hash(json([trace.agentId,trace.agentHash,trace.agentVersion,trace.series,trace.cohort,
        trace.metadata.requestTrace.evaluation?.channel,trace.position,operator,component,field,from,to,t.patch.fixedSetting])));
      for(const r of t.rows){
        if(r.before===false&&r.after===true){
          recovered.add(r.traceId);
          if(r.caseId)examples.add(json([trace.series,r.caseId]));
        }
        if(r.regressions?.length)regressed.add(r.traceId);
      }
    }
  }
  return {changes:changes.size,recovered:recovered.size,examples:examples.size,regressed:regressed.size,stale};
}

const keys={adopt:['trialId'],reject:['trialId'],track:['version','agentHash'],withdraw:[]};
function record(context,id,body){
  const {db,user,redactor,platform}=context;
  requireValue(isObject(body)&&typeof body.action==='string'&&Object.hasOwn(keys,body.action),'INVALID_DECISION');
  const action=body.action;
  const shape=['action','revision','note',...keys[action]];
  requireValue(Object.keys(body).length===shape.length&&shape.every(k=>Object.hasOwn(body,k)),'INVALID_DECISION');
  const now=iteration(db,id);
  if(now.revision!==body.revision)reject(409,'STALE_ITERATION');
  if(!now.actions.includes(action))reject(409,'DECISION_BLOCKED');
  const note=redactor.text(textField(body.note,600));
  const selected=now.decision?.trialId??body.trialId;
  const trial=now.trials.find(t=>t.id===selected);
  if(action!=='withdraw'&&(!trial||action!=='reject'&&trial.status!=='ready_for_review'))reject(409,'CANDIDATE_BLOCKED');
  let version=null,digest=null,cursor=null;
  if(action==='track'){
    version=textField(body.version,128);digest=body.agentHash;
    requireValue(/^[\w.:@-]+$/.test(version)&&redactor.text(version)===version&&typeof digest==='string'&&
      /^[a-f0-9]{64}$/.test(digest)&&digest!==now.baseHash&&version!==now.baseVersion&&
      (compareVersions(version,now.baseVersion)??1)>0,'INVALID_TARGET_BUILD');
    cursor=db.prepare('SELECT coalesce(max(revision),0) n FROM release_log WHERE agent=?').get(now.agentId).n;
  }
  db.prepare(`INSERT INTO iteration_events(trace_id,binding,trial_id,action,actor,note,created_ms,version,agent_hash,release_seq)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id,now.decision?.binding??now.binding,selected,action,user.id,note,Date.now(),version,digest,cursor);
  platform.audit(user.id,'iteration_'+action,{traceId:id,trial:selected,revision:now.revision});
  return iteration(db,id);
}

export async function iterationRoute(context){
  const {db,route}=context;
  const m=/^(GET|POST) \/api\/v1\/iterations\/([\w.:@-]+)$/.exec(route);
  if(!m)reject(404,'ROUTE_NOT_FOUND');
  if(m[1]==='GET')return iteration(db,m[2]);
  const body=await context.read();
  return transaction(db,()=>record(context,m[2],body));
}
