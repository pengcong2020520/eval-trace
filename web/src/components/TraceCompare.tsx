import { useState } from 'react';
import { ArrowUpRight, ClipboardList } from 'lucide-react';
import type { Trace,TraceList } from '../lib/types';
import { useAbortableFetch } from '../lib/hooks';
import { duration, shortId, useLang } from '../lib/i18n';
import { href } from '../lib/router';
import { useWorkspace } from '../lib/context';
import { Busy, Empty, Pager, Problem } from './Shared';
import { TraceChat } from './PayloadRenderer';
import { TraceQuality } from './TraceQuality';
import styles from './TraceDetail.module.css';

export default function TraceCompare({trace,compare,change,enqueue}:{trace:Trace;compare?:string;
  change:(id:string)=>void;enqueue:(id:string)=>void}) {
  const {t}=useLang(),{user}=useWorkspace();
  const [offset,move]=useState(0);
  const label=t('对照链路','Compare with');
  const list=useAbortableFetch<TraceList>(trace.sessionId?'/api/v1/traces?limit=100&offset='+offset+
    '&sessionId='+encodeURIComponent(trace.sessionId):null);
  const options=list.data?.items.filter(item=>item.traceId!==trace.traceId);
  const alternate=options?.find(item=>item.agentVersion!==trace.agentVersion&&item.inputPreview===trace.inputPreview);
  const selected=compare||alternate?.traceId||options?.[0]?.traceId||'';
  const other=useAbortableFetch<Trace>(selected&&selected!==trace.traceId?'/api/v1/traces/'+encodeURIComponent(selected):null);
  const pair=other.data?[trace,other.data].sort((a,b)=>(a.agentVersion||'').localeCompare(b.agentVersion||'',undefined,{numeric:true})):[];
  return <div className="column">
    <div className="row wrap">
      {!!options?.length&&<div className="grow">
        <select aria-label={label} value={selected} onChange={e=>change(e.target.value)}>
          {selected&&!options.find(s=>s.traceId===selected)&&<option value={selected}>{shortId(selected)}</option>}
          {options.map(item=><option key={item.traceId} value={item.traceId}>{item.agentVersion||item.name} · {shortId(item.traceId)}</option>)}
        </select>
      </div>}
      {user.role==='admin'&&other.data&&<button className="button dense" onClick={()=>enqueue(selected)}>
        <ClipboardList size={14}/>{t('送成对盲评','Queue blind pair')}</button>}
    </div>
    {list.data&&<Pager {...list.data} change={move}/>}
    <form className="row" onSubmit={e=>{e.preventDefault();const id=String(new FormData(e.currentTarget).get('id')).trim();if(id!==trace.traceId)change(id);}}>
      <div className="grow"><input name="id" aria-label={t('指定链路 ID','Other trace ID')} placeholder={t('或粘贴另一条 Trace ID','Or paste another trace ID')}
        required maxLength={160} pattern="[a-zA-Z0-9_:.@\-]+"/></div>
      <button className="button">{t('对比','Compare')}</button>
    </form>
    <Problem error={list.error} retry={list.retry}/><Problem error={other.error} retry={other.retry}/>
    {other.loading||list.loading?<Busy/>:!other.data&&!other.error?
      <Empty title={t('没有找到同会话的其他链路','No other trace in this session')}
        detail={t('可以输入另一条链路的 ID 查看两次回复。','Enter another trace ID to compare responses.')}/>:null}
    {other.data&&<>
      <p className="quiet small">{t('按版本排列。成对盲评要求回复前的完整对话一致。','Sorted by version. Blind pairs require identical context before the response.')}</p>
      <div className={styles.pair}>{pair.map(item=><div key={item.traceId}>
        <div className="row spread wrap">
          <h3>{item.agentVersion||shortId(item.traceId)}</h3>
          <a className="small" href={href('traces',{trace:item.traceId,tab:'path'})}>
            {duration(item.elapsedMs)} · {t('调用链','Spans')} <ArrowUpRight size={13}/></a>
        </div>
        <TraceQuality trace={item}/><TraceChat input={item.input} output={item.output}/>
      </div>)}</div>
    </>}
  </div>;
}
