import { memo } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react';
import type { Experiment, RunDetail, Runs } from '../lib/experiments';
import { isActive } from '../lib/experiments';
import { useAbortableFetch } from '../lib/hooks';
import { message } from '../lib/api';
import { dateTime, duration, number, percent, shortId, useLang } from '../lib/i18n';
import { href, useQueryState } from '../lib/router';
import { Badge, Busy, Empty, Pager, Problem } from './Shared';
import { EvidenceBadge } from './Identity';
import { CaseStatus } from './ExperimentMetrics';
import styles from '../pages/Experiments.module.css';

function Details({run}:{run:Experiment}) {
  const {t}=useLang(),{get,update}=useQueryState();
  const path='/api/v1/experiments/'+encodeURIComponent(run.id)+'?limit=20&offset='+(Number(get('pageCase'))||0);
  const {data,loading,error,retry}=useAbortableFetch<RunDetail>(run.status==='completed'?path:null);
  return <section className={styles.runDetails} data-testid="expanded-run">
    <div className="row wrap small quiet">
      <span>ID · <code>{shortId(run.id)}</code></span>
      {run.agentHash&&<span>{t('智能体','Agent')} · <code>{shortId(run.agentHash)}</code></span>}
      {run.datasetSha256&&<span>{t('数据','Dataset')} · <code>{shortId(run.datasetSha256)}</code></span>}
      <span>{t('重复','Repeats')} · {run.repeatK}</span>
    </div>
    {isActive(run.status)?<Busy label={t('运行中，完成后会更新当前记录。','Running. This entry will update when ready.')}/>:
      run.status!=='completed'&&<div className="problem">{message(run.summary?.failureCode??'EXPERIMENT_FAILED',t)}</div>}
    <Problem error={error} retry={retry}/>{loading&&!data&&<Busy/>}
    {data&&<>
      <div className="row wrap">
        <Badge>{t('L1 通过','L1 passed')} {number(data.summary.passed)} / {number(data.summary.validSamples??data.summary.samples)}</Badge>
        {data.summary.validSamples!=null&&data.summary.samples!==data.summary.validSamples&&
          <span className="small">{t('已排除证据不完整的试次。','Trials with incomplete evidence are excluded.')}</span>}
        <span className="small">pass@{data.summary.k} · {percent(data.summary.passAtK)}</span>
        <span className="small">pass^{data.summary.k} · {percent(data.summary.passHatK)}</span>
        <span className="small">{number(data.summary.tokens)} tokens · {data.summary.currency} {number(data.summary.cost,5)}</span>
      </div>
      {data.items.length>0?<div className="table-wrap">
        <table><thead><tr><th>{t('用例','Case')}</th><th>{t('通过与区间','Outcome / CI')}</th><th>{t('平均耗时','Mean latency')}</th><th>{t('证据','Evidence')}</th></tr></thead>
          <tbody>{data.items.map(item=><tr key={item.id}>
            <td className="break"><b>{item.title}</b>{item.failureCode&&<div className="small danger">{message(item.failureCode,t)}</div>}</td>
            <td><CaseStatus item={item}/></td><td>{duration(item.elapsedMs)}</td>
            <td>{item.traceId&&<a href={href('traces',{trace:item.traceId,tab:'path'})} className="link">
              {t('调用链','Spans')}<ArrowUpRight size={13}/></a>}</td>
          </tr>)}</tbody>
        </table>
        <Pager {...data} change={offset=>update({pageCase:offset})}/>
      </div>:<p className="quiet small">{t('此报告只包含汇总信息。','Only aggregate evidence is available.')}</p>}
    </>}
  </section>;
}
const RunRow=memo(function RunRow({run,expanded}:{run:Experiment;expanded:boolean}){
  const {t}=useLang(),{update,get}=useQueryState();
  const status=run.status==='completed'?t('已完成','Completed'):isActive(run.status)?t('进行中','Running'):t('未完成','Incomplete');
  const current=get('baseline');
  return <article className={styles.run}>
    <div className={styles.runHead}>
      <button className="row" onClick={()=>update({run:expanded?null:run.id,pageCase:null})} aria-expanded={expanded}>
        {expanded?<ChevronDown size={16}/>:<ChevronRight size={16}/>}
        <span className="truncate"><b>{run.name}</b>
          <span className="truncate quiet small">{dateTime(run.createdMs)} · {run.agentVersion||shortId(run.id)}</span>
        </span>
      </button>
      <span><EvidenceBadge source={run.provenance}/></span>
      <span className="small"><b>{percent(run.summary?.l1?.rate)}</b> · P95 {duration(run.summary?.p95Ms)}</span>
      <span><Badge dot tone={run.status==='completed'?'good':isActive(run.status)?'info':'bad'}>{status}</Badge></span>
      <div className="actions">
        {run.status==='completed'&&<>
          <button className={'button dense '+(current===run.id?'active':'')} aria-pressed={current===run.id} onClick={()=>update({baseline:current===run.id?null:run.id})}>
            {current===run.id?t('已选基线','Baseline set'):t('设为基线','Set baseline')}</button>
          <button className="button dense" disabled={!current||current===run.id}
            onClick={()=>update({tab:'compare',candidate:run.id,item:null,bucket:null,offset:null,k:null,run:null})}>
            {t('与基线对比','Compare')}</button>
        </>}
      </div>
    </div>
    {expanded&&<Details run={run}/>}
  </article>;
},(a,b)=>a.expanded===b.expanded&&a.run.id===b.run.id&&a.run.status===b.run.status&&a.run.updatedMs===b.run.updatedMs);

export default function ExperimentRuns({runs,create}:{runs:Runs;create:()=>void}) {
  const {t}=useLang(),{get,update}=useQueryState();
  const selected=get('run');
  return <section className="card">
    <div className="title-row">
      <h2>{t('实验记录','Runs')} · {number(runs.total)}</h2>
      <span className="small quiet">{runs.busy?t('有任务正在运行','Job in progress'):t('选择基线后，与另一条已完成的实验对比。','Set a baseline and compare it with another completed run.')}</span>
    </div>
    {runs.items.map(run=><RunRow key={run.id} run={run} expanded={run.id===selected}/>)}
    {!runs.items.length&&<Empty title={t('没有实验记录','No runs yet')}>
      <button className="button" onClick={create}>{t('选择版本运行','Run a snapshot')}</button>
    </Empty>}
    <Pager {...runs} change={offset=>update({offset,run:null,pageCase:null})}/>
  </section>;
}
