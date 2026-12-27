import {hash,isObject,json,reject,requireValue} from './contracts.mjs';

// Compare each judge to itself. Vote order, decimal movements and crossing a
// threshold are three different things. Only blocking dimensions can veto.
function movement(left,right){
  const changed=[],crossed=[];
  for(const row of left.rows.filter(x=>x.blocking)){
    const other=right.rows.find(x=>x.name===row.name);
    for(const [i,v] of left.evidence.entries()){
      const j=right.evidence.findIndex(w=>w.model===v.model);
      const a=row.scores[i],b=other.scores[j];
      if(a!==b)changed.push(row.name);
      if((a>=row.minimum)!==(b>=other.minimum))crossed.push(row.name);
    }
  }
  return {changed:[...new Set(changed)],crossed:[...new Set(crossed)]};
}

export function initCalibration(db){
  db.exec(`CREATE TABLE IF NOT EXISTS evaluator_calibration(
    target TEXT PRIMARY KEY,recheck_id TEXT NOT NULL REFERENCES semantic_rechecks ON DELETE CASCADE,
    before_ok INTEGER NOT NULL,after_ok INTEGER NOT NULL,actor TEXT NOT NULL,created_ms INTEGER NOT NULL)`);
}

function probes(db,local,rechecks,repeat){
  const rows=[];
  const get=db.prepare('SELECT before_ok,after_ok FROM evaluator_calibration WHERE target=?');
  for(const check of rechecks){
    if(check.kind!=='generation')continue;
    const edit=local.find(x=>x.id===check.studyId&&x.mode==='wording');
    if(!edit||edit.after.text!==check.text)continue;
    const version=check.rules.version;
    if(version!==edit.scoreVersion)continue;
    const semantic=repeat?movement(repeat.after,check.after):null;
    for(const id of [...edit.fixed,...edit.regressions]){
      const from=edit.before.checks.find(c=>c.id===id);
      const to=edit.after.checks.find(c=>c.id===id);
      if(!from||!to||typeof from.passed!=='boolean'||typeof to.passed!=='boolean'||from.passed===to.passed)continue;
      // The actual recheck must reproduce the edit's scores on both texts.
      const matches=(rule,v)=>!rule.unknown.includes(id)&&!rule.missing.includes(id)&&rule.failed.includes(id)!==v;
      const changed=from.passed?check.rules.candidate.loss:check.rules.candidate.fixed;
      if(!changed.includes(id)||!matches(check.rules.baseline,from.passed)||!matches(check.rules.candidate,to.passed)||
         !check.changedChecks.includes(id))continue;
      const target=hash(json([check.id,edit.id,check.before.input,check.after.input,id,version,from.passed,to.passed]));
      const saved=get.get(target);
      const anchor=saved?{before:!!saved.before_ok,after:!!saved.after_ok}:null;
      const errors=[];
      if(anchor){
        if(anchor.before!==from.passed)errors.push('original');
        if(anchor.after!==to.passed)errors.push('edit');
      }
      rows.push({target,id,label:from.label,studyId:edit.id,recheckId:check.id,writerId:edit.spanId,
        original:from.passed,edit:to.passed,from:edit.original,to:edit.value,version,
        semantic,anchor,errors,scope:'single_check',status:anchor?errors.length?'anchor_conflict':'aligned':
          !repeat?'missing_repeat':semantic.crossed.length?'semantic_change':'wording_sensitive'});
    }
  }
  return rows;
}

export function evaluatorTrust(db,results,checks){
  const repeat=checks.find(r=>r.kind==='repeat');
  const control=repeat?movement(repeat.before,repeat.after):null;
  const edits=probes(db,results,checks,repeat);
  const unstable=[...new Set(edits.filter(p=>p.status!=='aligned').map(p=>p.id))];
  const candidates=checks.filter(c=>c.kind!=='repeat').map(c=>{
    const reasons=[];
    const rule=c.rules.candidate;
    const semantics=['recovered','clear_pair'].includes(c.status);
    const executable=['recovered','clear_pair'].includes(rule.status);
    if(!semantics)reasons.push('semantic_unresolved');
    if(!executable)reasons.push('rule_unresolved');
    if(executable&&c.after.status==='flagged')reasons.push('rule_missed_failure');
    if(c.judgeOverlap)reasons.push('judge_overlap');
    if(!control)reasons.push('no_repeat');
    else if(control.crossed.length)reasons.push('rating_drift');
    const sensitive=unstable.filter(id=>rule.fixed.includes(id)||rule.loss.includes(id));
    if(sensitive.length)reasons.push('unstable_check');
    if(c.preference!=='variant')reasons.push('no_blind_preference');
    return {id:c.id,status:!semantics||!executable?'unresolved':reasons.length?'review':'corroborated',
      reasons,sensitive,joint:c.jointRecovery,admission:'diagnostic_only'};
  });
  return {control,edits,candidates,unstable,admission:'diagnostic_only'};
}

// Single-item operator attestations are separate from two-person blind votes.
// They cannot change a historical score, authorize a patch or train a label.
export function calibrate(context,study,body,trust){
  const {db,user,platform}=context;
  requireValue(isObject(body)&&Object.keys(body).length===4&&typeof body.target==='string'&&
    typeof body.before==='boolean'&&typeof body.after==='boolean','INVALID_CALIBRATION');
  const edit=trust.edits.find(p=>p.target===body.target);
  if(!edit)reject(409,'STALE_CALIBRATION');
  const prior=edit.anchor;
  if(prior&&(prior.before!==body.before||prior.after!==body.after))reject(409,'CALIBRATION_CONFLICT');
  if(!prior){
    db.prepare('INSERT INTO evaluator_calibration VALUES(?,?,?,?,?,?)').run(
      body.target,edit.recheckId,Number(body.before),Number(body.after),user.id,Date.now());
    platform.audit(user.id,'check_calibration',{traceId:study.trace.traceId,target:body.target});
  }
  return {target:body.target,scope:edit.scope,admission:'diagnostic_only'};
}
