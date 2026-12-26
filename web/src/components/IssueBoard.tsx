import {useState} from 'react';
import {api,message} from '../lib/api';
import {useToast,useWorkspace} from '../lib/context';
import {useAbortableFetch} from '../lib/hooks';
import {useLang} from '../lib/i18n';
import {useQueryState} from '../lib/router';
import {name} from '../lib/badcases';
import {Badge,Problem} from './Shared';
import styles from './BadCases.module.css';

interface Summary {id:string;revision:string;label?:string;cause:string;requests:number}
interface Issue extends Summary {
  state:string;score:number;band:string;agentId:string;topic:string;assignee:string|null;assigneeName:string|null;
  subjects:number|null;subjectCoverage:number;sessions:number;examples:number;lead:string;open:number;firstAt:number;
  factors:{severity:number;spread:number;growth:number;recurrence:number};
  versions:{version:string;sessions:number;requests:number;open:number}[];
  compatible:Summary[];
  repairs:{changes:number;recovered:number;examples:number;regressed:number;stale:number};
  history:{sequence:number;action:string;note?:string;createdMs:number}[];
}
type Index={items:Issue[];total:number;active:number;requests:number};

export function IssueBoard({traceId,reload}:{traceId?:string;reload:()=>void}){
  const {t}=useLang(),toast=useToast(),{user}=useWorkspace();
  const {get,update}=useQueryState(),id=get('issue');
  const [expanded,expand]=useState(!!id),[offset,page]=useState(0),[band,filter]=useState(''),[busy,setBusy]=useState(false);
  const url='/api/v1/issues';
  const list=useAbortableFetch<Index>(url+'?limit=6&band='+band+'&offset='+offset);
  const item=useAbortableFetch<Issue>(id?url+'/'+id:null);
  const d=item.data,rows=list.data;
  const show=(key:string)=>name(key,t);
  function select(issue?:Issue) {
    expand(!!issue);
    update({issue:issue?.id,id:issue?.lead,group:null,flag:null,case:null,tier:null,state:null,offset:null});
  }
  async function act(action:string,fields:Record<string,unknown>={}){
    if(!d)return;
    setBusy(true);
    try{
      await api(url+'/'+d.id,{body:{action,revision:d.revision,...fields}});
      list.retry();item.retry();reload();
      if(action==='split')update({id:null,offset:null});
    }catch(error){toast({text:message(error,t),error:true});list.retry();item.retry();}
    finally{setBusy(false);}
  }
  function note(form:HTMLFormElement){
    const f=new FormData(form),action=String(f.get('action')),otherId=f.get('other');
    const other=d?.compatible.find(i=>i.id===otherId);
    void act(action,{note:f.get('note'),otherId,otherRevision:other?.revision,traceId});
  }
  return <div className={'card '+styles.screen}>
    <div className="row spread wrap">
      <button className="link" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{t('按问题处理','Manage issues')} {expanded?'▴':'▾'}</button>
      {rows&&<span>{t('待处理问题','Active issues')} {rows.active} · {t('异常请求','Flagged requests')} {rows.requests}</span>}
      {id&&<button className="link" onClick={()=>select()}>{t('取消问题筛选','Clear issue filter')}</button>}
    </div>
    <Problem error={list.error||item.error} retry={()=>{list.retry();item.retry();}}/>
    {expanded&&rows&&<>
      <div className="actions">
        {['','P0','P1','P2'].map(b=><button className="button dense" aria-pressed={band===b} key={b} onClick={()=>{page(0);filter(b);}}>{b||t('全部优先级','All priorities')}</button>)}
        {offset>0&&<button className="link" onClick={()=>page(offset-6)}>{t('上一组','Previous issues')}</button>}
        {offset+6<rows.total&&<button className="link" onClick={()=>page(offset+6)}>{t('下一组','More issues')}</button>}
      </div>
      <div className={styles.issues}>
        {rows.items.map(i=><button key={i.id} aria-pressed={i.id===id} onClick={()=>select(i)}>
          <span><Badge tone={i.band==='P0'?'bad':'neutral'}>{i.band}</Badge> {i.topic||i.agentId} · {show(i.state)}</span>
          <b>{i.label||show(i.cause)}</b>
          <span>{t('请求','Requests')} {i.requests} · {t('会话','Sessions')} {i.sessions}</span>
        </button>)}
      </div>
      {!rows.items.length&&<p className="quiet">{t('没有匹配的问题','No matching issues')}</p>}
      {d&&<div key={d.revision} className={styles.controls}>
        <div className="row wrap spread"><b>{d.topic||d.agentId} · {d.label||show(d.cause)}</b>
          {d.assigneeName&&<span>{t('负责人','Owner')} {d.assigneeName}</span>}
          {!d.assignee&&<button className="button" disabled={busy} onClick={()=>void act('claim')}>{t('认领问题','Claim issue')}</button>}
          {d.assignee===user.id&&<button className="link" disabled={busy} onClick={()=>void act('release')}>{t('取消认领','Release issue')}</button>}
        </div>
        <span>{t('涉及用例','Examples')} {d.examples} · {t('可识别用户','Identifiable users')} {d.subjects??t('未提供标识','Unknown')}
          {d.subjects!=null&&' ('+d.subjectCoverage+'/'+d.requests+')'} · {t('未解决请求','Unresolved requests')} {d.open}/{d.requests}</span>
        <span className="quiet">{t('排序得分','Priority score')} {d.score} = {t('严重度','Severity')} {d.factors.severity} + {t('影响范围','Reach')} {d.factors.spread} + {t('复发','Recurrence')} {d.factors.recurrence} + {t('会话数增长','Session growth')} {d.factors.growth}</span>
        {!!(d.repairs.changes||d.repairs.stale)&&<div>
          <b>{t('隔离实验去重后','Distinct local results')}</b> · {d.repairs.changes} {t('项变更','changes')} · {d.repairs.recovered} {t('条请求改善','requests improved')} · {d.repairs.examples} {t('个用例','examples')} · {d.repairs.regressed} {t('条新增失败','regressions')}
          {!!d.repairs.stale&&<p>{t('证据已变化，未计入的实验','Stale trials excluded')} · {d.repairs.stale}</p>}
        </div>}
        <div className={styles.issues}>{d.versions.map(v=><div key={v.version}><b>{v.version||t('版本未知','Version unknown')}</b>
          <span>{v.sessions} {t('个会话','sessions')} · {v.requests} {t('次异常','alerts')}</span></div>)}</div>
        <p className="quiet">{t('只展示受影响的会话数量，未计入各版本总流量。合并和拆分不会修改盲审记录。','These are affected sessions, without traffic denominators. Grouping never changes blind decisions.')}</p>
        <form className="actions" onSubmit={e=>{e.preventDefault();note(e.currentTarget);}}>
          <select name="action" aria-label={t('处理方式','Issue action')}>
            <option value="note">{t('补充调查记录','Add investigation note')}</option>
            {d.requests>1&&traceId&&<option value="split">{t('拆出当前对话','Separate selected request')}</option>}
            {!!d.compatible.length&&<option value="merge">{t('合并其他问题到此处','Merge another issue here')}</option>}
          </select>
          {!!d.compatible.length&&<select name="other" aria-label={t('合并来源','Merge source')}>
            {d.compatible.map(o=><option key={o.id} value={o.id}>{o.label||show(o.cause)} · {o.requests} · {o.id.slice(0,6)}</option>)}</select>}
          <input name="note" required maxLength={1000} placeholder={t('记录原因','Explain the decision')}/>
          <button className="button" disabled={busy}>{t('保存处理记录','Record decision')}</button>
        </form>
        {!!d.history.length&&<details><summary>{t('处理记录','History')} · {d.history.length}</summary>
          {d.history.map(h=><p key={h.sequence}>{new Date(h.createdMs).toLocaleString()} · {show(h.action)} {h.note}</p>)}</details>}
      </div>}
    </>}
  </div>;
}
