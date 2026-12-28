import {useState} from 'react';
import {IterationPanel} from './IterationPanel';
import { api, message } from '../lib/api';
import { useToast } from '../lib/context';
import { useAbortableFetch } from '../lib/hooks';
import { useLang } from '../lib/i18n';
import { go, useQueryState } from '../lib/router';
import { advice, gateLabel, name, states, type Case, type List } from '../lib/badcases';
import { Badge, Busy, Pager, Problem } from './Shared';
import {RepairPanel} from './RepairPanel';
import {CauseStudies} from './CauseStudies';
import {CauseEvidence} from './CauseEvidence';
import {IssueBoard} from './IssueBoard';
import {CheckSummary,CheckResults} from './IndependentChecks';
import styles from './BadCases.module.css';

const path='/api/v1/badcases';
function Investigation({data:c,refresh}:{data:Case;refresh:()=>void}) {
  const {t}=useLang(),{update}=useQueryState();
  const {causes,proposal,retrieval,impact,sample}=c.report;
  const display=(s:string)=>name(s,t);
  const open=(span?:string)=>go('traces',{trace:c.traceId,span});
  const toast=useToast();
  async function qualify(candidateId:string){
    try {
      const row=await api<{id:string}>(path+'/'+encodeURIComponent(c.traceId)+'/qualify',{body:{candidateId}});
      go('review',{item:row.id,first:row.id});
    }catch(error){toast({text:message(error,t),error:true});}
  }
  async function reviewAgain(){
    try{
      const row=await api<{id:string}>(path+'/'+encodeURIComponent(c.traceId)+'/review',{body:{queueId:c.queueId}});
      go('review',{item:row.id,first:row.id});
    }catch(error){toast({text:message(error,t),error:true});}
  }
  const current=c.attempts.filter(a=>a.latest);
  const passed=current.filter(a=>a.status==='passed').length;
  const missing=[...new Set(current.filter(a=>a.status!=='passed').map(a=>a.reason))];
  return <article className={'card '+styles.detail}>
    <section>
      <div className="row spread wrap">
        <h2>{c.caseId||c.agentId} · {c.topic||t('请求','Request')} · {c.agentVersion}</h2>
        <div className="actions"><button className="link" onClick={()=>open()}>{t('查看调用链','Open trace')}</button>
          {c.queueId&&!c.regressionId&&['disputed','inconclusive'].includes(c.state)&&<button className="button" onClick={()=>void reviewAgain()}>{t('重新发起双人盲审','Restart blind review')}</button>}
          {c.reviewable&&<button className="button primary" onClick={()=>go('review',{item:c.queueId,first:c.queueId})}>{t('进入标注','Review case')}</button>}</div>
      </div>
      <div className="actions">
        <Badge tone="info">{display(c.state)}</Badge>
        <Badge>{display(impact)}</Badge>
        <span className="quiet tiny">{t('诊断门禁','Diagnostic gates')}</span>
        {c.report.gate.map(([g,s],i)=><Badge key={i} tone={s==='passed'?'good':s==='failed'?'bad':'warn'}>{g} · {gateLabel(s,t)}</Badge>)}
        <Badge tone={c.report.business==='failed'?'bad':'neutral'}>{t('业务','Business')} · {display(c.report.business)}</Badge>
        {sample&&<Badge>{display('sample')} · {sample.rate*100}%</Badge>}
      </div>
      {c.messages.map((m,i)=><div key={i} className={m.role==='user'?styles.user:styles.answer}>
        <b>{m.role==='user'?t('用户','User'):'AI'}</b><span>{m.content}</span></div>)}
      <div className={styles.answer}><b>{impact==='sent'?'AI':t('输出记录','Output')}</b>
        <span>{c.output||display(impact)}</span></div>
    </section>
    <CauseEvidence data={c.diagnosis} gates={c.report.gate}/>
    <RepairPanel trace={c} refresh={refresh}/>
    <IterationPanel trace={c} refresh={refresh}/>
    <CauseStudies key={JSON.stringify([c.traceId,c.state,c.report.independent,c.active])} trace={c}/>
    <section>
      <div className="row spread wrap"><h2>{t('分诊与根因','Triage and causes')}</h2>
        <button className="link" onClick={()=>update({issue:null,group:c.groupKey,offset:null,state:null,flag:null,tier:null,case:null})}>
          {t('同类记录','Related cases')} · {c.frequency}</button></div>
      <div className="actions">{c.flags.map(k=><Badge key={k}>{k==='L1'||k==='L2'?k+t(' 未通过',' failed'):display(k)}</Badge>)}</div>
      <CheckResults trace={c}/>
      {retrieval&&<button className={styles.knowledge} onClick={()=>open(retrieval.spanId)}>
        {t('知识检索','Retrieval')}　{t('选中片段','Selected')} {retrieval.selected??'—'}　{t('上下文资料','Supplied')} {retrieval.provided??'—'}　{t('生成引用','Citations')} {retrieval.cited??'—'}
        {retrieval.missing==null&&<span>　{t('资料标识无法核对','Source IDs could not be checked')}</span>}
        {!!retrieval.missing?.length&&<span className="danger">　{t('待核对','Check')} {retrieval.missing.join(' · ')}</span>}</button>}
      {causes.map((a,i)=><div key={i} className={styles.finding}>
        <div className="actions"><Badge tone={a.level==='reproduced'?'teal':a.level==='hypothesis'?'warn':'neutral'}>{display(a.level)}</Badge>
          <strong>{display(a.code)}</strong>{a.label&&<span className="quiet">{a.label}</span>}
          {a.spanId&&<button className="link" onClick={()=>open(a.spanId)}>{t('定位节点','Inspect span')}</button>}</div>
        {a.expected&&<div>{display(a.expected.kind==='retain'?'mustInclude':'mustExclude')} “{a.expected.value}”</div>}
        {!!a.chain?.length&&<div className="actions">{a.chain.map(p=><button key={p.spanId} className={styles.signal}
          onClick={()=>open(p.spanId)}>{p.stage==='select'?t('检索','Retrieval'):display(p.stage)} · {p.seen==null?t('未知','Unknown'):p.seen?t('含原词','Found'):t('无原词','Absent')}</button>)}</div>}
        {!!a.votes?.length&&<div className={styles.compare}>{a.votes.map((v,j)=><div key={v.spanId}>
          <button className="link" onClick={()=>open(v.spanId)}>{t('裁判','Judge')} {j+1} · {v.score}</button>
          <p>{v.quote?'“'+v.quote+'”':display('unverified_quote')}</p>{v.reason&&<p className="quiet">{v.reason}</p>}</div>)}</div>}
        {i===0&&<div className="quiet">{advice(a.code,t)}</div>}
      </div>)}
      {proposal&&<div className={styles.fix}><strong>{t('节点复验','Local replay')} · {display(proposal.operator)} {proposal.from} → {proposal.to}</strong>
        <div className={styles.compare}>{[proposal.before,proposal.after].map((v,i)=><div key={i}>
          <b>{i?t('调整后','After'):t('原记录','Before')}</b><p>{v.text}</p></div>)}</div>
        {proposal.preview&&<details><summary>{t('组装草稿 · 原词检查','Assembled draft · literal checks')}{'　'}
          {proposal.preview.before}/{proposal.preview.total} → {proposal.preview.after}/{proposal.preview.total}</summary>
          <p>{proposal.preview.text}</p>
          {!!proposal.preview.regressions.length&&<p className="danger">{t('新增失败','New failures')} {proposal.preview.regressions.join(' · ')}</p>}
        </details>}
        <small>{t('本地重放，未调用模型或发送消息。最终答复还需要独立复测。','Local replay only. No model or delivery call. Verify the final answer separately.')}</small></div>}
    </section>
    <section>
      <div className="row spread wrap"><h2>{c.regressionId?t('回归验证','Regression'):t('回归预检','Regression preview')}</h2>
        {c.evidence?.datasetId&&<button className="link" onClick={()=>go('datasets',{dataset:c.evidence?.datasetId,item:c.regressionId})}>{t('回归集','Regression set')}</button>}</div>
      {c.parents.map(id=><button key={id} className="link" onClick={()=>update({id})}>{t('查看复发来源','Open original failure')}</button>)}
      {c.evidence&&<div>{c.evidence.failureId} {c.evidence.note}{c.evidence.correction&&<p>{t('参考修正','Correction')}　{c.evidence.correction}</p>}</div>}
      {!c.regressionId&&c.tier!=='clear'&&<p className="quiet">{c.state==='disputed'?t('两人判定不一致，已暂停验证。','Reviewers disagree. Verification is paused.'):
        c.state==='dismissed'?t('复核合格，无需新增回归。','Reviewers cleared this case.'):
        c.state==='inconclusive'?t('原回归用例缺失或已变更，需重新审核。','Review again after a regression case changes or expires.'):
        c.state==='investigate'?t('缺少可审核的答复，请先核对调用链。','Check the trace for missing delivery evidence.'):
        t('两人独立判定失败后，按审核规则自动复测。预检不计为修复。','Automatic verification requires two independent failure reviews. Previews never count as fixes.')}</p>}
      {Object.entries(c.active??{}).map(([k,v])=><div key={k}><b>{display(k)}</b>　{v.join(' · ')}</div>)}
      {c.active&&<div className="quiet">{t('复测会核对前文、附件、评测标准和调用回执。回答与参考修正不同，需独立复核。','Retests check history, attachments, criteria and receipts. A different answer requires independent review.')}</div>}
      {!!current.length&&<strong>{t('最新版本','Latest revision')} {current[0].version} · {passed} / {current.length} {t('通过','passed')}</strong>}
      {missing.length>0&&<div className="actions">{missing.map(k=><Badge key={k} tone="warn">{display(k)}</Badge>)}</div>}
      {c.repeat!=null&&<p className="quiet">{t('同一版本的每个批次必须完成计划的 '+c.repeat+' 次复测，并且全部通过。','Each cohort of this revision must pass all '+c.repeat+' scheduled trials.')}</p>}
      {c.attempts.map(a=><details key={a.candidateId}>
        <summary><Badge tone={a.status==='passed'?'good':a.status==='failed'?'bad':'warn'}>{display(a.status)}</Badge> {a.version} {a.trial&&display(a.cohort)+' #'+a.trial} · {a.reason==='unresolved'?display('unresolved_check'):display(a.reason)}</summary>
        <p>{a.reply}</p>
        {a.reason==='business_review'&&<button className="button" onClick={()=>void qualify(a.candidateId)}>{t('发起语义盲审','Review meaning')}</button>}{a.reason!=='expired'&&<button className="link" onClick={()=>go('traces',{trace:a.candidateId})}>{t('查看复测对话','Retest conversation')}</button>}
      </details>)}
    </section>
  </article>;
}

export default function BadCases(){
  const {t}=useLang(),{get,update}=useQueryState();
  const params=new URLSearchParams({limit:'16',offset:get('offset')||'0'});
  for(const key of ['tier','state','flag','group','case','issue'])if(get(key))params.set(key,get(key));
  const queue=useAbortableFetch<List>(path+'?'+params),list=queue.data;
  const id=get('id')||list?.items[0]?.traceId;
  const detail=useAbortableFetch<Case>(id?path+'/'+encodeURIComponent(id):null);
  const filters=[['tier',t('全部来源','All sources'),['anomaly','sample','engineering','coverage']],
    ['state',t('全部状态','All states'),states],
    ['flag',t('全部信号','All signals'),['safety','escaped','failure','unresolved_check','judge_disagreement','unverified_quote',
      'missing_assessment','panel_failure','panel_dispute','independent_failure','recurrence','negative','execution','citation_gap','L1','L2']]] as const;
  const counts=list?.counts??{};
  const [revision,invalidate]=useState(0);
  const refresh=()=>{queue.retry();detail.retry();invalidate(n=>n+1);};
  return <>
    <IssueBoard key={revision} traceId={detail.data?.traceId} reload={()=>{queue.retry();detail.retry();}}/>
    <CheckSummary trace={detail.data} reload={refresh}/>
    <div className={styles.metrics}>
      {['pending','second_review','disputed','waiting','reopened','verified'].map(s=>
        <button key={s} onClick={()=>update({state:get('state')===s?null:s,offset:null,id:null,tier:null,flag:null,case:null,group:null})}
          aria-pressed={get('state')===s}><span>{name(s,t)}</span><strong>{counts[s]??0}</strong></button>)}
    </div>
    <div className="actions">
      {filters.map(([k,title,choices])=><select key={k} value={get(k)} aria-label={title}
        onChange={e=>update({[k]:e.target.value,id:null,offset:null})}>
        <option value="">{title}</option>{choices.map(s=><option key={s} value={s}>{name(s,t)}</option>)}</select>)}
      <form onSubmit={e=>{e.preventDefault();update({case:String(new FormData(e.currentTarget).get('case')).trim(),id:null,offset:null,group:null});}}>
        <input key={get('case')} name="case" aria-label={t('用例编号','Case ID')} defaultValue={get('case')} placeholder={t('输入用例编号后回车','Case ID + Enter')}/></form>
      {get('group')&&<Badge tone="info">{t('同类记录','Related cases')}</Badge>}
      <button className="link" onClick={()=>go('review',{tab:'badcases'})}>{t('全部记录','All cases')}</button>
      <button className="link" onClick={refresh}>{t('刷新','Refresh')}</button>
    </div>
    <Problem error={queue.error} retry={queue.retry}/>
    {!list&&!queue.error?<Busy/>:<div className={styles.workspace}>
      <div className={'card '+styles.queue}>
        <div className="row spread"><strong>{t('分诊队列','Triage')} · {list?.total}</strong><span className="quiet small">{t('按优先级排序','Priority order')}</span></div>
        <div className={styles.list}>
          {list?.items.map(r=><button key={r.traceId} aria-pressed={r.traceId===id} onClick={()=>update({id:r.traceId})}>
            <span className="row spread"><b>{r.caseId||r.agentId} {r.trial?' · #'+r.trial:''}</b>
              <Badge tone={r.urgent?'bad':r.tier==='sample'?'teal':'neutral'}>{name(r.state,t)}</Badge></span>
            <span className="truncate">{r.inputPreview}</span>
            <span className="truncate quiet small">{name(r.cause||r.tier,t)} · {r.agentVersion}</span>
          </button>)}
          {!list?.total&&<p className="quiet">{t('没有匹配的记录','No matching cases')}</p>}
        </div>
        {list&&list.total>list.limit&&<Pager {...list} change={offset=>update({offset,id:null})}/>}
      </div>
      {detail.error?<Problem error={detail.error} retry={detail.retry}/>:detail.data?<Investigation key={JSON.stringify([revision,detail.data.traceId,detail.data.regressionId])} data={detail.data} refresh={refresh}/>:id?<Busy/>:null}
    </div>}
  </>;
}
