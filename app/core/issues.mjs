import {randomUUID} from 'node:crypto';
import {decode,hash,isObject,json,paging,reject,requireValue,textField} from './contracts.mjs';
import {transaction} from './sql.mjs';
import {compareVersions} from './regression-evidence.mjs';
import defaults from '../eval/defaults.json' with {type:'json'};

import {issueProgress,issueRepairs} from './iterations.mjs';

export function initIssues(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS issue_alias(
      origin TEXT PRIMARY KEY,target TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS issue_split(
      trace_id TEXT PRIMARY KEY REFERENCES traces ON DELETE CASCADE,target TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS issue_events(
      sequence INTEGER PRIMARY KEY,issue_id TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,
      note TEXT,related TEXT,created_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS issue_history ON issue_events(issue_id,sequence);`);
}

export const issueKey=`coalesce((SELECT target FROM issue_split WHERE trace_id=b.trace_id),
  (SELECT target FROM issue_alias WHERE origin=b.group_key),b.group_key)`;
const visible="b.tier IN ('anomaly','engineering')";
export const issueFilter=visible+' AND '+issueKey+'=?';

function scan(db) {
  const groups=new Map(),events=new Map();
  const rows=db.prepare(`SELECT ${issueKey} issue_id,b.group_key,b.trace_id,b.priority,b.state,b.started,
    b.active_json IS NOT NULL active,EXISTS(SELECT 1 FROM iteration_events WHERE trace_id=b.trace_id) tracked,
    t.owner_id,t.agent_id,t.agent_version,t.source,t.environment,r.session_id,r.case_id,r.series,
    json_extract(t.metadata_json,'$.requestTrace.evaluation.topic') topic,
    json_extract(t.metadata_json,'$.requestTrace.evaluation.subjectId') subject,
    json_extract(b.report_json,'$.flags') flags_json,json_extract(b.report_json,'$.causes[0].code') cause,
    json_extract(b.report_json,'$.causes[0].label') label
    FROM badcase_index b JOIN traces t USING(trace_id) JOIN trace_requests r USING(trace_id)
    WHERE ${visible} ORDER BY b.started,b.trace_id`);
  for(const record of rows.iterate()){
    const row=decode(record);
    issueProgress(db,row);
    if(!groups.has(row.issueId))groups.set(row.issueId,[]);
    groups.get(row.issueId).push(row);
  }
  for(const ev of db.prepare('SELECT * FROM issue_events ORDER BY sequence').iterate()){
    if(!groups.has(ev.issue_id))continue;
    const entry=events.get(ev.issue_id)??{assignee:null,last:0};
    if(ev.action==='claim')entry.assignee=ev.actor;
    if(ev.action==='release')entry.assignee=null;
    entry.last=ev.sequence;events.set(ev.issue_id,entry);
  }
  const people=new Map(db.prepare('SELECT id,username FROM users').all().map(u=>[u.id,u.username]));
  return [...groups].map(([id,group])=>{
    const issue=project(id,group,events.get(id));
    return {...issue,assigneeName:people.get(issue.assignee)??null};
  });
}
const boundary=r=>hash(json([r.ownerId,r.source,r.agentId,r.environment,r.topic]));
const done=r=>['verified','dismissed'].includes(r.state);
const count=(rows,fn)=>new Set(rows.map(fn).filter(Boolean)).size;

function project(id,rows,tracking={}) {
  const open=rows.filter(r=>!done(r)),active=open.length?open:rows;
  const first=rows[0],last=rows.at(-1);
  const lead=active.reduce((p,r)=>p.priority>r.priority?p:r);
  const flags=[...new Set(active.flatMap(r=>r.flags))];
  const sessions=count(rows,r=>r.sessionId);
  const subjects=rows.filter(r=>typeof r.subject==='string'&&r.subject.trim()&&!r.subject.includes('[REDACTED]'));
  const versions=[...Map.groupBy(rows,r=>r.agentVersion)].map(([version,items])=>({
    version,requests:items.length,sessions:count(items,r=>r.sessionId),open:items.filter(r=>!done(r)).length
  }));
  if(versions.every(v=>compareVersions(v.version,v.version)===0))versions.sort((a,b)=>compareVersions(a.version,b.version));
  // An increase in affected sessions is a volume signal, not a measured
  // degradation rate. We have no traffic denominator for unobserved versions.
  const growth=versions.length>=2&&versions.at(-1).sessions>versions.at(-2).sessions;
  const recurrence=active.some(r=>r.state==='reopened'||r.flags.includes('recurrence'));
  const {priority,issues}=defaults.triage;
  const factors={severity:lead.priority,spread:Math.min(issues.maxSpread,count(active,r=>r.sessionId)-1),
    recurrence:recurrence?issues.recurrence:0,growth:growth?issues.growth:0};
  const score=Object.values(factors).reduce((a,b)=>a+b,0);
  const band=lead.priority>=priority.urgent||recurrence?'P0':score>=priority.failure?'P1':'P2';
  const state=!open.length?'closed':recurrence?'reopened':open.every(r=>r.state==='waiting')?'waiting':
    tracking.assignee?'investigating':'open';
  return {id,revision:hash(json([tracking.last,rows.map(r=>[r.traceId,r.state,r.priority,r.flags,r.iteration])])),
    boundary:boundary(first),agentId:first.agentId,topic:first.topic,cause:lead.cause,label:lead.label,
    state,band,score,factors,flags,versions,requests:rows.length,sessions,open:open.length,
    subjects:subjects.length?count(subjects,r=>r.subject):null,subjectCoverage:subjects.length,
    examples:count(rows,r=>r.caseId&&json([r.series,r.caseId])),firstAt:first.started,lastAt:last.started,
    assignee:tracking.assignee??null,lead:lead.traceId,members:rows};
}

const publicIssue=({members,...rest})=>rest;
function list(db,params) {
  const {limit,offset}=paging(params),band=params.get('band'),state=params.get('state');
  const all=scan(db);
  const filtered=all.filter(i=>(!band||band===i.band)&&(!state||state===i.state))
    .sort((a,b)=>Number(a.state==='closed')-Number(b.state==='closed')||a.band.localeCompare(b.band)||
      b.score-a.score||b.lastAt-a.lastAt||a.id.localeCompare(b.id));
  return {total:filtered.length,offset,limit,requests:all.reduce((n,i)=>n+i.requests,0),
    active:all.filter(r=>r.state!=='closed').length,items:filtered.slice(offset,offset+limit).map(publicIssue)};
}
export function getIssue(db,id) {
  const issue=scan(db).find(i=>i.id===id);
  if(!issue)reject(404,'ISSUE_NOT_FOUND');
  return issue;
}
const history=(db,id)=>db.prepare('SELECT * FROM issue_events WHERE issue_id=? ORDER BY sequence DESC LIMIT 50').all(id).map(decode);
function change({db,user,platform},id,body) {
  const issue=getIssue(db,id);
  if(body.revision!==issue.revision)reject(409,'STALE_ISSUE');
  const {action}=body;
  requireValue(['claim','release','note','merge','split'].includes(action));
  const note=['merge','split','note'].includes(action)?textField(body.note,1000):null;
  const now=Date.now();
  const event=(key,verb,related)=>db.prepare('INSERT INTO issue_events(issue_id,action,actor,note,related,created_ms) VALUES(?,?,?,?,?,?)')
    .run(key,verb,user.id,note,related,now);
  let related=null;
  if(action==='merge'){
    const source=getIssue(db,textField(body.otherId));
    if(source.id===id||source.boundary!==issue.boundary)reject(409,'ISSUE_SCOPE_MISMATCH');
    if(source.revision!==body.otherRevision)reject(409,'STALE_ISSUE');
    for(const member of source.members){
      const split=db.prepare('UPDATE issue_split SET target=? WHERE trace_id=?').run(id,member.traceId);
      if(!split.changes)db.prepare('INSERT OR REPLACE INTO issue_alias VALUES(?,?)').run(member.groupKey,id);
    }
    // Flatten existing redirects so later occurrences join the selected issue.
    db.prepare('UPDATE issue_alias SET target=? WHERE target=?').run(id,source.id);
    related=source.id;event(source.id,'merged_into',id);
  }
  if(action==='split'){
    const member=issue.members.find(r=>r.traceId===body.traceId);
    if(!member||issue.members.length<2)reject(409,'SPLIT_REQUIRES_MEMBER');
    related=randomUUID();
    db.prepare('INSERT OR REPLACE INTO issue_split VALUES(?,?)').run(member.traceId,related);
    event(related,'split_from',id);
  }
  if(action==='claim'&&issue.assignee&&issue.assignee!==user.id)reject(409,'ISSUE_ASSIGNED');
  if(action==='release'&&issue.assignee!==user.id)reject(409,'NOT_ASSIGNED');
  event(id,action,related);platform.audit(user.id,'issue_'+action,{id,related});
  return {id,related};
}

export async function issueRoute(context) {
  const {db,route,url,redactor}=context;
  if(route==='GET /api/v1/issues')return list(db,url.searchParams);
  const match=/^(GET|POST) \/api\/v1\/issues\/([\w-]+)$/.exec(route);
  if(!match)reject(404,'ROUTE_NOT_FOUND');
  const id=match[2];
  if(match[1]==='GET'){
    const groups=scan(db),issue=groups.find(i=>i.id===id);
    if(!issue)reject(404,'ISSUE_NOT_FOUND');
    const compatible=groups.filter(i=>i.boundary===issue.boundary&&i.id!==id);
    return {...publicIssue(issue),repairs:issueRepairs(db,issue.members),history:history(db,id),
      compatible:compatible.map(({id,revision,label,cause,requests})=>({id,revision,label,cause,requests}))};
  }
  const body=redactor.object(await context.read());
  requireValue(isObject(body));
  return transaction(db,()=>change(context,id,body));
}
