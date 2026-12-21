import { useState } from 'react';
import { ArrowUpRight, CheckCircle2 } from 'lucide-react';
import { dateTime, duration, number, percent, shortId, useLang } from '../lib/i18n';
import { useWorkspace } from '../lib/context';
import type { Incident, Overview, Safety, Sample } from '../lib/rollout';
import { explanation } from '../lib/rollout';
import { Badge } from './Shared';
import styles from '../pages/Rollout.module.css';

type Inspect=(id:string)=>void;
type Change=(action:'claim'|'resolve',issue:Incident,reason?:string)=>void;

function State({value}:{value:Safety}){
  const {t}=useLang();
  if(value.report?.breached)return <Badge dot tone="bad">{t('已越线','Breached')}</Badge>;
  if(value.status==='measured')return <Badge dot tone="good">{t('正常','Healthy')}</Badge>;
  if(value.status==='fixture-drill')return <Badge dot tone="info">{t('演练已核验','Drill verified')}</Badge>;
  if(value.warning)return <Badge dot tone="warn">{t('小样本预警','Early warning')}</Badge>;
  return <Badge dot>{value.status==='insufficient'?t('样本不足','Not enough samples'):t('证据不足','Evidence unavailable')}</Badge>;
}
export function TraceRows({items,inspect}:{items:Sample[];inspect:Inspect}){
  const {t}=useLang();
  return <div className={styles.samples}>
    {items.map(row=>{
      const error=['failed','error'].includes(row.status);
      const review=row.status==='needs-review';
      return <button key={row.traceId} onClick={()=>inspect(row.traceId)} title={row.traceId}>
        <Badge tone={error?'bad':review?'warn':'neutral'}>{error?t('异常','Error'):review?t('待复核','Review'):
          ['completed','ok'].includes(row.status)?t('完成','Complete'):row.status}</Badge>
        <span className="truncate grow">{row.errorCode||shortId(row.traceId)}</span>
        <span className="small quiet">{duration(row.elapsedMs)}</span><ArrowUpRight size={14}/>
      </button>;
    })}
  </div>;
}

export function Thresholds({data,inspect}:{data:Overview;inspect:Inspect}){
  const {t}=useLang(),{safety,policy}=data;
  const {report,warning}=safety,limits=policy.thresholds;
  const values=[
    {name:t('错误率','Error rate'),value:report?.errorRate,max:limits.maxErrorRate,format:percent},
    {name:t('复核率','Review rate'),value:report?.reviewRate,max:limits.maxReviewRate,format:percent},
    {name:t('P95 延迟','P95 latency'),value:report?.p95Ms,max:limits.maxP95Ms,format:duration},
    {name:t('平均费用','Mean cost')+' · '+policy.currency,value:report?.avgCost,max:limits.maxAvgCost,format:(v:number)=>number(v,4)},
  ];
  return <section className="card">
    <div className="title-row">
      <h2>{t('安全护栏 · 近 5 分钟','Safety · last 5 min')}</h2>
      <State value={safety}/>
    </div>
    <div className="pad column">
      <div className="row spread small">
        <span>{t('候选版任务','Candidate tasks')}</span><b>{safety.samples??0} / {limits.minSamples}</b>
      </div>
      <progress aria-label={t('护栏样本数','Safety samples')} max={limits.minSamples} value={safety.samples??0}/>
      <div className={styles.readings}>
        {values.map(({name,value,max,format})=><div key={name}>
          <span className="quiet small">{name}</span>
          <b className={value!=null&&value>max?'danger':''}>{value==null?'—':format(value)}</b>
          <span className="quiet small">≤ {format(max)}</span>
        </div>)}
      </div>
      {warning&&<p className={styles.warn}>
        {t('低流量时已观察到失败或超时，请优先检查异常链路。','Failures or slow samples at low volume. Inspect the traces.')}
      </p>}
      <p className="small quiet">{t('只计候选版本阶段内的实际任务，排除影子、白名单和评测流量。','Only candidate tasks in this step count. Shadow, allowlisted and evaluation traffic are excluded.')}</p>
      {safety.reasonCodes?.map(code=><p className="small quiet" key={code}>{explanation(code,t)}</p>)}
      {!!safety.traces?.length&&<>
        <b className="small">{t('优先检查的样本','Inspect first')}</b>
        <TraceRows items={safety.traces} inspect={inspect}/>
      </>}
    </div>
  </section>;
}

function IncidentCard({issue,data,inspect,change,busy}:{
  issue:Incident;data:Overview;inspect:Inspect;change:Change;busy:boolean;
}){
  const {t}=useLang(),{user}=useWorkspace();
  const [reason,write]=useState('');
  const closed=issue.state==='resolved',candidate=issue.snapshot.safety,recovery=issue.recovery;
  const drill=issue.snapshot.drill&&data.drillAvailable&&data.step.current==='off';
  const canResolve=drill||recovery.status==='measured'&&!recovery.report?.breached;
  return <article className={styles.incident}>
    <div className="row spread wrap">
      <b>#{issue.revision} · {issue.action==='auto_rollback'?t('自动回滚','Automatic rollback'):t('紧急回滚','Emergency rollback')}</b>
      <Badge tone={closed?'good':'warn'}>{closed?t('已恢复','Resolved'):issue.owner||t('待认领','Unclaimed')}</Badge>
    </div>
    <span className="quiet small">{dateTime(issue.at)}</span>
    <p className="break">{issue.reason==='SAFETY_BREACH'?t('安全护栏越线','Safety threshold breached'):issue.reason}</p>
    {!!candidate?.traces?.length&&<details>
      <summary>{t('回滚前样本','Before rollback')} · {candidate.traces.length}</summary>
      <TraceRows items={candidate.traces} inspect={inspect}/>
    </details>}
    <div className="row wrap spread">
      <span className="small break">{t('稳定版','Stable')} {issue.snapshot.stableVersion} · {recovery.samples??0} {t('条','items')}</span>
      <State value={recovery}/>
    </div>
    {!!recovery.traces?.length&&<details>
      <summary>{t('恢复样本','Recovery samples')}</summary>
      <TraceRows items={recovery.traces} inspect={inspect}/>
    </details>}
    {closed?<p className="small quiet break">{issue.resolution}</p>:
      !issue.owner?<button disabled={busy} className="button" onClick={()=>change('claim',issue)}>{t('认领事件','Claim incident')}</button>:
        issue.owner===user.username&&<>
          <label className="field">{t('恢复说明','Resolution')}
            <textarea maxLength={300} rows={2} value={reason} onChange={e=>write(e.target.value)}/>
          </label>
          {!canResolve&&<p className={styles.warn}>{explanation('RECOVERY_EVIDENCE_REQUIRED',t)}</p>}
          <button className="button" disabled={busy||!canResolve||!reason.trim()} onClick={()=>change('resolve',issue,reason)}>
            {drill?t('核验演练恢复','Verify drill recovery'):t('核验恢复','Verify recovery')}</button>
        </>}
  </article>;
}

export function Incidents({data,inspect,change,busy}:{data:Overview;inspect:Inspect;change:Change;busy:boolean}){
  const {t}=useLang();
  const active=data.incidents.filter(row=>row.state!=='resolved').length;
  return <section className="card">
    <div className="title-row">
      <h2>{t('值班与恢复','Incident recovery')}</h2><Badge tone={active?'warn':'neutral'}>{active} {t('待处理','open')}</Badge>
    </div>
    {!data.incidents.length?<div className="pad column">
      <b><CheckCircle2 className="positive" size={16}/> {t('暂无回滚事件','No rollback incidents')}</b>
      <p className="quiet small">{t('回滚后，由认领人核验稳定版的新样本，写下处理结果再关闭事件。','After a rollback, the owner verifies fresh stable-version samples and records the resolution.')}</p>
    </div>:data.incidents.map(issue=><IncidentCard key={issue.revision} {...{issue,data,inspect,change,busy}}/>)}
  </section>;
}
