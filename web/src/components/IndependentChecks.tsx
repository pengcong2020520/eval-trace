import {useState} from 'react';
import {api,message} from '../lib/api';
import {useAbortableFetch} from '../lib/hooks';
import {useToast} from '../lib/context';
import {useLang} from '../lib/i18n';
import {go,useQueryState} from '../lib/router';
import {Badge,Problem} from './Shared';
import type {Case} from '../lib/badcases';
import styles from './BadCases.module.css';

const path='/api/v1/detection';
interface Summary {
  requests:number;gaps:number;checked:number;failed:number;total:number;judge:boolean;
  rules:{id:string;scope:string;label:string;kind:string}[];
  external:{traceId:string;name:string;queueId?:string;status:string;source:string}[];
}
const review=(id:string)=>go('review',{item:id,first:id});
export function CheckSummary({trace,reload}:{trace?:Case;reload:()=>void}){
  const {t}=useLang(),toast=useToast(),{update}=useQueryState();
  const [offset,page]=useState(0);
  const {data:d,error,retry}=useAbortableFetch<Summary>(path+'?offset='+offset);
  const [busy,setBusy]=useState(false);
  async function submit(id:string,action:string,body:Record<string,unknown>){
    setBusy(true);
    try {
      const result=await api<{id:string;count?:number}>(path+'/'+encodeURIComponent(id)+'/'+action,{body});
      if(action==='review'){review(result.id);return;}
      toast({text:action==='rules'?t('已检查 '+result.count+' 条记录','Scanned '+result.count+' records'):t('已保存','Saved')});
      retry();reload();
    } catch(err){toast({text:message(err,t),error:true});}
    finally{setBusy(false);}
  }
  if(!d)return <Problem error={error} retry={retry}/>;
  return <div className={'card '+styles.screen}>
    <div className="row spread wrap">
      <b>{t('评测覆盖','Assessment coverage')}</b>
      <span>{t('已封存请求','Sealed requests')} {d.requests}</span>
      <button className="link" onClick={()=>update({issue:null,tier:null,offset:null,id:null,state:null,flag:'missing_assessment',case:null,group:null})}>
        {t('缺少业务评测','Missing assessment')} {d.gaps}</button>
      <span>{t('已独立检查','Independently checked')} {d.checked}</span>
      <span>{t('独立检查失败','Independent failures')} {d.failed}</span>
    </div>
    <details><summary>{t('独立复评与检查规则','Independent review and checks')} · {d.rules.length}</summary>
      {trace&&<div className={styles.controls}>
        <b>{trace.agentId} · {trace.caseId||trace.topic||t('当前输入','Current input')} · {t('第','Turn ')}{trace.position}{t('轮','')}</b>
        {trace.report.coverageGap&&!trace.queueId&&<button disabled={busy} className="button" onClick={()=>void submit(trace.traceId,'review',{})}>
          {t('送入盲审','Send to blind review')}</button>}
        <p className="quiet">{t('用实际送达的答复检查历史和后续请求。同一来源、环境、渠道和轮次内生效。命中规则只说明该项通过。','Checks delivered replies in past and future requests from the same source, environment, channel and turn. Passing a rule only verifies that criterion.')}</p>
        <form key={trace.traceId} className="actions" onSubmit={e=>{e.preventDefault();void submit(trace.traceId,'rules',Object.fromEntries(new FormData(e.currentTarget)));}}>
          <input required name="label" maxLength={128} aria-label={t('检查项','Check name')} placeholder={t('检查项','Check name')}/>
          <select name="scope" aria-label={t('检查范围','Check scope')}><option value="example">{t('同一用例','Same example')}</option>
            {trace.topic&&<option value="topic">{t('同一题型','Same topic')}</option>}</select>
          <select name="kind" aria-label={t('条件','Condition')}><option value="retain">{t('必须包含','Must contain')}</option><option value="avoid">{t('不得包含','Must omit')}</option></select>
          <input required name="phrase" maxLength={256} aria-label={t('检查内容','Phrase')} placeholder={t('检查内容','Phrase')}/>
          <button className="button primary" disabled={busy||!trace.agentId}>{t('保存并检查','Save and scan')}</button>
        </form>
        {d.judge?<form key={'judge'+trace.traceId} className="actions" onSubmit={e=>{e.preventDefault();void submit(trace.traceId,'judge',Object.fromEntries(new FormData(e.currentTarget)));}}>
          <input required name="reference" maxLength={8000} placeholder={t('填写合格参考答案','Supply a positive reference')}/>
          <button className="button" disabled={busy}>{t('调用已校准裁判复评','Recheck with calibrated judge')}</button>
        </form>:<span className="quiet">{t('发布校准合格的裁判后，可独立复评回答含义。','Publish a calibrated judge to evaluate meaning.')}</span>}
      </div>}
      {d.rules.map(r=><div className="row spread wrap" key={r.id}><span>{r.label} · {r.scope==='topic'?t('同一题型','Same topic'):t('同一用例','Same example')}</span>
        <button className="link" disabled={busy} onClick={()=>void submit(r.id,'retire',{})}>{t('停用并保留历史','Retire and retain history')}</button></div>)}
    </details>
    {!!d.total&&<details><summary>{t('运行时分诊与未封存记录','Runtime triage and unsealed records')} · {d.total}</summary>
      <p className="quiet">{t('可以核对调用链和已有的盲审任务。未封存的证据不能证明修复成功。','Inspect traces and available blind tasks. Unsealed evidence cannot verify a fix.')}</p>
      {d.external.map(r=><div key={r.traceId} className="row spread wrap">
        <button className="link" onClick={()=>go('traces',{trace:r.traceId})}>{r.source} · {r.name} · {r.status}</button>
        {r.queueId&&<button className="link" onClick={()=>review(r.queueId!)}>{t('进入盲审','Blind review')}</button>}</div>)}
      <div className="actions">{offset>0&&<button className="link" onClick={()=>page(offset-20)}>{t('上一页','Previous')}</button>}
        {offset+20<d.total&&<button className="link" onClick={()=>page(offset+20)}>{t('下一页','Next')}</button>}</div>
    </details>}
  </div>;
}

export function CheckResults({trace:c}:{trace:Case}){
  const {t}=useLang();
  return <>{c.report.coverageGap&&<p className="quiet">{t('本次会话缺少业务评测。当前展示最后一次送达的答复。','Session has no business assessment. Showing the last delivered answer.')}</p>}
    {c.report.independent?.map(check=><div key={check.id}>
      <Badge tone={check.passed?'good':'warn'}>{check.source==='rule'?t('独立规则','Independent rule'):t('已校准裁判','Calibrated judge')} · {check.passed?t('通过','Passed'):t('失败','Failed')}</Badge>
      {' '}{check.label} {check.phrase} {check.quotes?.join(' · ')}
    </div>)}</>;
}
