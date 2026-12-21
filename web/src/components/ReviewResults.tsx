import { useState } from 'react';
import { ArrowUpRight, CheckCircle2 } from 'lucide-react';
import { useAbortableFetch } from '../lib/hooks';
import { dateTime, number, useLang } from '../lib/i18n';
import { go, useQueryState } from '../lib/router';
import { verdictName } from '../lib/review';
import type { Decision, Results } from '../lib/review';
import { Badge, Busy, Empty, Pager, Problem } from './Shared';
import { Conversation } from './PayloadRenderer';
import { TraceDrawer } from './TraceDetail';
import styles from '../pages/Review.module.css';

function Result({row,inspect}:{row:Decision;inspect:(id:string,span?:string)=>void}){
  const {t}=useLang();
  const {fields}=row.data;
  const [open,setOpen]=useState(false);
  const statuses={confirmed:t('两人一致','Agreed'),disputed:t('意见分歧','Disputed'),second_review:t('待复核','Awaiting review')};
  const source=[[row.traceId,row.material.spanId],[row.otherTraceId,row.material.otherSpanId]];
  if(row.material.swap)source.reverse();
  return <details className={styles.result} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>
      <span className="row wrap">
        <Badge tone={row.verdict==='pass'?'good':row.verdict==='fail'?'bad':'purple'}>{verdictName(row.verdict,t)}</Badge>
        <span className="grow truncate">{row.material.messages?.findLast(m=>m.role==='user')?.content}</span>
        {row.effectiveFailureId&&<Badge>{row.effectiveFailureId}</Badge>}
        <Badge tone={row.reviewStatus==='disputed'?'warn':row.reviewStatus==='confirmed'?'good':'neutral'}>{statuses[row.reviewStatus]}</Badge>
        <span className="quiet small">{row.role==='independent'?t('复核','Second'):t('首审','First')} · {dateTime(row.updatedMs,true)}</span>
      </span>
    </summary>
    {open&&<div className="column pad">
      <Conversation items={row.material.messages}/>
      <div className={styles.answers}>
        {row.material.outputs.map((text,i)=>{
          const [id,span]=source[i];
          return <div key={i} className={styles.answer}>
            <div className="row spread">
              <strong>{row.kind==='single'?t('AI 助手','AI assistant'):i?'B':'A'}</strong>
              {id&&<button className="link" onClick={()=>inspect(id,span??undefined)}>{t('来源链路','Source trace')}<ArrowUpRight size={14}/></button>}
            </div>
            <p className={styles.verbatim}>{text||t('未回复','No reply')}</p>
          </div>;
        })}
      </div>
      {!!row.material.followup?.length&&<Conversation items={row.material.followup}/>}
      {fields.quote&&<q className="break">{fields.quote}</q>}
      <p className="break"><b>{t('判断理由','Reason')} · </b>{fields.note}</p>
      {row.failureId&&row.failureId!==row.effectiveFailureId&&<span className="small quiet">
        {t('原分类','Original category')} {row.failureId} → {row.effectiveFailureId}</span>}
      {row.failureId&&fields.correctedOutput&&<div className={styles.correction}>
        <b><CheckCircle2 size={15}/> {t('已验证的修正','Verified correction')}</b>
        <p className={styles.verbatim}>{fields.correctedOutput}</p>
      </div>}
      <div className="row wrap">
        {row.regressionSet&&<button className="link" onClick={()=>go('datasets',{dataset:row.regressionSet,item:row.data.regressionId})}>
          {t('查看回归用例','Regression case')} <ArrowUpRight size={14}/></button>}
        {row.calibrationSet&&<button className="link" onClick={()=>go('datasets',{dataset:row.calibrationSet,item:row.data.calibrationId})}>
          {t('查看校准样本','Calibration sample')} <ArrowUpRight size={14}/></button>}
      </div>
    </div>}
  </details>;
}
export default function ReviewResults() {
  const {t}=useLang(),{get,update}=useQueryState();
  const [source,show]=useState<{id:string;span?:string}>();
  const {data,error,loading,retry}=useAbortableFetch<Results>('/api/v1/review/results?limit=20&offset='+encodeURIComponent(get('offset')||'0'));
  return <section className="card">
    <div className="title-row">
      <h2>{t('标注成果','Results')} · {number(data?.total)}</h2>
      <button className="link" onClick={()=>go('review',{tab:'align'})}>{t('裁判校准','Judge alignment')}<ArrowUpRight size={14}/></button>
    </div>
    <Problem error={error} retry={retry}/>
    {loading&&!data&&<Busy/>}
    {data?.items.length===0&&<Empty title={t('还没有已提交的判断','No decisions yet')}/>}
    {data?.items.map(row=><Result key={row.id} row={row} inspect={(id,span)=>show({id,span})}/>)}
    {data&&<Pager {...data} change={offset=>update({offset})}/>}
    {source&&<TraceDrawer {...source} close={()=>show(undefined)}/>}
  </section>;
}
