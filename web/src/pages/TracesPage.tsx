import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowUpRight, Check, CircleAlert, Clock, ListFilter, Plug, RefreshCw, Search, X } from 'lucide-react';
import { useAbortableFetch, useMedia } from '../lib/hooks';
import { useHotkeys } from '../lib/hotkeys';
import { useWorkspace } from '../lib/context';
import { dateTime, duration, number, useLang } from '../lib/i18n';
import { preview } from '../lib/payload';
import { go, useQueryState } from '../lib/router';
import type { Query } from '../lib/router';
import type { TraceList,TraceRow } from '../lib/types';
import { Badge, Busy, Empty, IconButton, Pager, Problem } from '../components/Shared';
import styles from './TracesPage.module.css';

const DiagnosisPage=lazy(()=>import('./DiagnosisPage'));
const TraceDetail=lazy(()=>import('../components/TraceDetail'));

const criteria=['q','source','status','version','model','environment','minMs','maxMs','minScore','maxScore','bloat','sessionId','experimentId'];
const clear=Object.fromEntries(criteria.map(k=>[k,null]));
const reset={trace:null,tab:null,span:null,compare:null,wide:null,focus:null};
const size=200;
function Status({status}:{status:string}) {
  const {t}=useLang();
  return status==='ok'?<span className={styles.ok} title={t('执行完成','Completed')}><Check size={12}/></span>:
    status==='error'?<CircleAlert className="danger" size={16} aria-label={t('发生异常','Execution error')}/>:
    <Clock className="quiet" size={15} aria-label={status}/>;
}
function TraceTable({data,selected,select}:{data:TraceList;selected:string;select:(id:string)=>void}) {
  const {t}=useLang(),viewport=useRef<HTMLDivElement>(null);
  const items=data.items;
  const virtual=useVirtualizer({
    count:items.length,estimateSize:()=>67,overscan:6,
    getScrollElement:()=>viewport.current,getItemKey:i=>items[i].traceId,
  });
  const rows=virtual.getVirtualItems();
  const idx=items.findIndex(i=>i.traceId===selected);
  useEffect(()=>{
    if(idx!==-1)virtual.scrollToIndex(idx,{align:'auto'});
  },[idx,virtual]);
  function render(row:TraceRow,index:number) {
    const input=preview(row.inputPreview)||row.name;
    const output=preview(row.outputPreview,'assistant').replace(/^#{1,6}\s+|\*\*/gm,'');
    const active=selected===row.traceId;
    return <button key={row.traceId} data-trace={row.traceId} data-index={index} className={styles.result}
      aria-pressed={active} onClick={()=>select(row.traceId)}
      onKeyDown={e=>{
        if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;
        e.preventDefault();
        const to=index+(e.key==='ArrowDown'?1:-1);
        if(items[to]) {
          select(items[to].traceId);
          requestAnimationFrame(()=>viewport.current?.querySelector<HTMLButtonElement>('[data-index="'+to+'"]')?.focus());
        }
      }}>
      {row.failedLayer&&row.status==='ok'?<strong className="danger small" title={t('执行完成，评测未通过','Completed with evaluation failure')}>
        {row.failedLayer}</strong>:<Status status={row.status}/>}
      <span className={styles.prompt}>
        <b className="truncate" title={input}>{input}</b>
        <span className="truncate quiet small">{row.errorCode||output||t('未记录 AI 回复','No recorded response')}</span>
      </span>
      <span className={styles.version}>
        <span className="truncate">{row.agentVersion||row.agentId||row.model||row.source}</span>
        <span className="tiny quiet truncate">{row.agentVersion&&row.agentId||row.name||row.environment}</span>
      </span>
      <span className={styles.elapsed}>
        <span>{duration(row.elapsedMs)}</span>
        <span className="tiny quiet">{row.spanCount} {t('节点','spans')}</span>
      </span>
      <span className={styles.score}>{number(row.minScore,2)}</span>
      <span className={styles.date}>{dateTime(row.startMs,true)}</span>
    </button>;
  }
  return <div className={styles.table}>
    <div className={styles.tableHead}>
      <span/><span>{t('用户输入 / AI 输出','Input / response')}</span>
      <span className={styles.version}>{t('版本','Version')}</span>
      <span className={styles.elapsed}>{t('耗时','Duration')}</span>
      <span className={styles.score}>{t('最低分','Min score')}</span><span className={styles.date}>{t('开始时间','Started')}</span>
    </div>
    <div className={styles.viewport} ref={viewport} data-testid="trace-list">
      <svg width="1" height={rows[0]?.start||0} aria-hidden="true"/>
      {rows.map(v=>render(items[v.index],v.index))}
      <svg width="1" height={Math.max(0,virtual.getTotalSize()-(rows.at(-1)?.end||0))} aria-hidden="true"/>
    </div>
  </div>;
}

function FilterBar({facets,change}:{facets:TraceList['facets'];change:(q:Query,replace?:boolean)=>void}) {
  const {t}=useLang(),{get}=useQueryState();
  const [query,type]=useState(get('q'));
  const search=useRef<HTMLInputElement>(null);
  const facetsOpen=criteria.slice(4).some(k=>get(k));
  const [open,toggle]=useState(facetsOpen);
  const count=criteria.slice(4).filter(k=>get(k)).length;
  const savedQuery=get('q');
  useEffect(()=>{type(savedQuery);},[savedQuery]);
  useEffect(()=>{
    if(savedQuery===query.trim())return;
    const timer=setTimeout(()=>change({q:query.trim()},true),280);
    return ()=>clearTimeout(timer);
  },[savedQuery,query]);
  useHotkeys(e=>{if(e.key==='/'){e.preventDefault();search.current?.focus();}});
  const labels:Record<string,string>={source:t('来源','Source'),status:t('运行状态','Status'),
    version:t('版本','Version'),model:t('模型','Model'),environment:t('环境','Environment'),
    ok:t('执行完成','Completed'),error:t('发生异常','Error'),waiting:t('等待中','Waiting'),cancelled:t('已取消','Cancelled'),
    runtime:t('内部运行','Runtime'),simulation:t('模拟','Simulation'),http:'HTTP',otlp:'OTLP'};
  function facet(key:string){
    const choices=facets[key]||[];
    return <select className={styles.facet} aria-label={labels[key]} value={get(key)}
      onChange={e=>change({[key]:e.target.value})}>
      <option value="">{labels[key]}</option>
      {get(key)&&!choices.some(o=>o.value===get(key))&&<option value={get(key)}>{get(key)}</option>}
      {choices.map(({value,count:n})=><option key={value} value={value}>
        {Object.hasOwn(labels,value)?labels[value]:value} ({n})</option>)}
    </select>;
  }
  return <div className={styles.filters}>
    <div className={styles.mainFilters}>
      <label className="search"><Search size={16}/>
        <input ref={search} type="search" maxLength={256} placeholder={t('搜索输入、回复或工具','Search input, response or tool')}
          aria-label={t('搜索链路','Search traces')} value={query} onChange={e=>type(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter')change({q:query.trim()});}}/>{!query&&<kbd>/</kbd>}
      </label>
      <div className={styles.common}>{facet('source')}{facet('status')}{facet('version')}</div>
      <button className={'button '+(count||open?'active':'')} aria-expanded={open} onClick={()=>toggle(!open)}>
        <ListFilter size={15}/>{t('筛选','Filters')}{count?' · '+count:''}</button>
      {criteria.some(k=>get(k))&&<IconButton label={t('重置筛选','Reset filters')} onClick={()=>{type('');change(clear);}}><X size={15}/></IconButton>}
    </div>
    {open&&<form className={styles.advanced} onSubmit={e=>{e.preventDefault();toggle(false);}}>
      <div className={styles.moreCommon}>{facet('source')}{facet('status')}{facet('version')}</div>
      <div className={styles.more}>{facet('model')}{facet('environment')}
        {Object.entries({minMs:t('最短 ms','Min ms'),maxMs:t('最长 ms','Max ms'),
          minScore:t('评分下限','Min score'),maxScore:t('评分上限','Max score')}).map(([key,title])=>
          <input key={key} type="number" step="any" placeholder={title} aria-label={title} value={get(key)}
            onChange={e=>change({[key]:e.target.value},true)}/>)}
        <label className="check-line"><input type="checkbox" checked={get('bloat')==='1'}
          onChange={e=>change({bloat:e.target.checked?'1':''})}/>{t('仅载荷膨胀','Bloat only')}</label>
      </div>
      <button className="button dense" type="submit">{t('收起','Done')}</button>
    </form>}
  </div>;
}

export default function TracesPage(props:{openSettings:()=>void}) {
  const {get}=useQueryState();
  return get('mode')==='diagnosis'?<Suspense fallback={<Busy/>}><DiagnosisPage/></Suspense>:<TraceExplorer {...props}/>;
}
function TraceExplorer({openSettings}:{openSettings:()=>void}) {
  const {t}=useLang(),{user}=useWorkspace();
  const {get,update}=useQueryState();
  const small=useMedia('(max-width: 899px)');
  const [ratio,setRatio]=useState(54);
  const container=useRef<HTMLDivElement>(null);
  const params=new URLSearchParams({limit:String(size),offset:get('offset')||'0'});
  for(const key of criteria) if(get(key))params.set(key,get(key));
  const {data,loading,error,retry}=useAbortableFetch<TraceList>('/api/v1/traces?'+params);
  const [facets,remember]=useState<TraceList['facets']>({});
  useEffect(()=>{if(data)remember(data.facets);},[data]);
  const filter=criteria.some(key=>get(key));
  const selected=get('trace')||(!small&&get('focus')!=='off'&&data?.items[0]?.traceId)||'';
  const single=!!selected&&(small||get('wide')==='1');
  function select(id:string) {update({...reset,trace:id});}
  function close(){update({...reset,focus:'off'});}
  function change(q:Query,replace=false){update({...reset,offset:null,...q},replace);}
  function adjust(value:number){setRatio(Math.min(72,Math.max(40,Math.round(value/2)*2)));}
  useHotkeys(e=>{if(e.key==='Escape'&&selected)close();});
  return <div className={'page fixed '+styles.page}>
    {!single&&<>
      <div className="page-head">
        <div className="page-title"><h1>{t('链路观测','Traces')}</h1>
          {data&&<Badge>{number(data.total)}</Badge>}</div>
        <div className="actions">
          <button className="button" onClick={()=>go('traces',{mode:'diagnosis'})}>{t('根因分析','Root causes')}</button>
          <IconButton label={t('刷新链路','Refresh traces')} onClick={retry} disabled={loading}><RefreshCw size={16} className={loading?'spin':''}/></IconButton>
          {user.role==='admin'&&<button className="button" onClick={openSettings}><Plug size={15}/>{t('接入应用','Connect app')}</button>}
        </div>
      </div>
      <FilterBar facets={facets} change={change}/>
    </>}
    <div className={'card '+styles.split} data-open={!!selected&&!single} ref={container}>
      {!single&&<section className={styles.master} aria-label={t('链路列表','Trace list')}>
        <Problem error={error} retry={retry}/>
        {loading&&!data?<Busy/>:data?.items.length?<TraceTable data={data} selected={selected} select={select}/>:
          data&&<Empty title={filter?t('没有匹配的链路','No matching traces'):t('还没有记录','No traces yet')}
            detail={filter?t('减少筛选条件，或换一个关键词。','Try fewer filters or another keyword.'):
              t('在沙箱运行一次示例，查看用户输入、AI 回复和每一步调用。','Run a sample in Sandbox to see the request, response and every span.')}>
            {filter?<button className="button" onClick={()=>change(clear)}>{t('清空筛选','Clear filters')}</button>:
              <button className="button primary" onClick={()=>go('sandbox')}>{t('打开沙箱','Open sandbox')}<ArrowUpRight size={15}/></button>}
          </Empty>}
        {data&&<Pager {...data} change={offset=>change({offset})}/>}
      </section>}
      {selected&&!single&&<div role="separator" aria-label={t('调整详情宽度','Resize details')}
        aria-orientation="vertical" aria-valuenow={ratio} aria-valuemax={72} aria-valuemin={40} tabIndex={0}
        className={styles.divider} onDoubleClick={()=>adjust(54)}
        onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();adjust(ratio+(e.key==='ArrowLeft'?2:-2));}}}
        onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e=>{
          if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
          const rect=container.current!.getBoundingClientRect();adjust(100*(rect.right-e.clientX)/rect.width);
        }}/>}
      {selected&&<div className={styles.right} data-width={single?'full':ratio}>
        <Suspense fallback={<Busy/>}><TraceDetail key={selected} traceId={selected} span={get('span')} tab={get('tab')} compare={get('compare')}
          change={q=>update({trace:selected,tab:null,span:null,compare:null,...q})} close={close} expanded={single}
          expand={small?undefined:()=>update({trace:selected,wide:single?null:1})}/></Suspense>
      </div>}
    </div>
  </div>;
}
