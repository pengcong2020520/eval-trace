import { lazy, Suspense, useState } from 'react';
import { ArrowRight, ClipboardList, Database, Expand, Link2, Minimize2, Plus, X } from 'lucide-react';
import type { Trace } from '../lib/types';
import { api, copy, message } from '../lib/api';
import { useAbortableFetch } from '../lib/hooks';
import { useToast, useWorkspace } from '../lib/context';
import { dateTime, duration, number, object, pretty, shortId, useLang } from '../lib/i18n';
import { go, href } from '../lib/router';
import { organize } from '../lib/waterfall';
import { Badge, Busy, CodeBlock, CopyButton, Dialog, IconButton, Problem, Tabs } from './Shared';
import { EvidenceBadge } from './Identity';
import { Fold, TraceChat } from './PayloadRenderer';
import { TraceQuality } from './TraceQuality';
import styles from './TraceDetail.module.css';

const TraceDiagnosis=lazy(()=>import('./TraceDiagnosis'));
const Payload=lazy(()=>import('./SpanPayload'));
const TraceWaterfall=lazy(()=>import('./TraceWaterfall'));
const AddToDataset=lazy(()=>import('./AddToDatasetModal'));
const TraceCompare=lazy(()=>import('./TraceCompare'));

export interface Selection {tab?:string;span?:string;compare?:string}
interface Props extends Selection {
  traceId:string;close:()=>void;change:(q:Selection)=>void;expand?:()=>void;expanded?:boolean;embedded?:boolean;
}

export function TraceDrawer({id,span,waterfall=false,close}:{id:string;span?:string;waterfall?:boolean;close:()=>void}) {
  const {t}=useLang();
  const [selection,select]=useState<Selection>({tab:span||waterfall?'path':'chat',span});
  return <Dialog drawer title={t('查看链路','Trace detail')} close={close}>
    <TraceDetail embedded traceId={id} {...selection} change={select} close={close}/>
  </Dialog>;
}

export default function TraceDetail({traceId,tab,span,compare,change,close,expand,expanded,embedded}:Props) {
  const {t}=useLang(),toast=useToast(),{user}=useWorkspace();
  const admin=user.role==='admin';
  const [modal,setModal]=useState(false),[saving,setSaving]=useState(false);
  const {data:trace,error,retry}=useAbortableFetch<Trace>('/api/v1/traces/'+encodeURIComponent(traceId));
  const current=tab==='path'||tab==='compare'?tab:span?'path':'chat';
  const selected=current==='path'?(trace?.spans.find(s=>s.spanId===span)??organize(trace?.spans??[])[0]?.span):undefined;
  const spanId=selected?.spanId;
  async function share() {
    try {
      await copy(location.origin+href('traces',{trace:traceId,tab:current,span:spanId,compare:current==='compare'?compare:null}));
      toast(t('已复制定位链接','Link copied'));
    } catch (e) { toast({text:message(e,t),error:true}); }
  }
  async function enqueue(otherTraceId?:string) {
    setSaving(true);
    try {
      const row=await api<{id:string;duplicate?:boolean}>('/api/v1/review/queue',{body:{traceId,spanId,otherTraceId}});
      toast(row.duplicate?t('这条样本已在队列中','Already queued'):t('已送入标注队列','Queued for review'));
    } catch(e){toast({text:message(e,t),error:true});}finally{setSaving(false);}
  }
  const action=spanId?t('所选节点','Selected span'):t('完整链路','Full trace');
  return <section className={styles.detail} data-embedded={!!embedded} aria-label={t('链路详情','Trace details')}>
    <header className={styles.top}>
      <div className="row spread">
        <div className={'row '+styles.head}>
          <div className="truncate"><strong>{trace?.agentId||trace?.name||shortId(traceId)}</strong></div>
          {trace?.agentVersion&&<Badge tone="teal">{trace.agentVersion}</Badge>}
          {trace&&<EvidenceBadge source={trace.environment==='simulation'?'simulation':trace.provenance}/>}
        </div>
        <div className={styles.right}>
          {expand&&<IconButton label={expanded?t('恢复分栏','Restore split'):t('展开详情','Expand details')} onClick={expand}>
            {expanded?<Minimize2 size={15}/>:<Expand size={15}/>}</IconButton>}
          {!embedded&&<IconButton label={t('关闭详情','Close details')} onClick={close}><X size={17}/></IconButton>}
        </div>
      </div>
      {trace&&<div className={styles.tools}>
        {admin&&!embedded&&<>
          <button className="button dense primary" title={action} onClick={()=>setModal(true)}>
            <Plus size={14}/>{t('加入评测集','Add to dataset')}</button>
          <button className="button dense" title={action} disabled={saving} onClick={()=>void enqueue()}>
            <ClipboardList size={14}/>{t('送入标注队列','Queue review')}</button>
          {!!trace.metadata.requestTrace&&<button className="button dense" onClick={()=>go('review',{tab:'badcases',id:traceId})}>
            {t('异常分诊','Bad cases')}</button>}
        </>}
        <button className="button dense flat" onClick={share} aria-label={t('复制节点定位链接','Copy span link')}>
          <Link2 size={14}/>{t('复制链接','Copy link')}</button>
        {embedded&&<a href={href('traces',{trace:traceId,tab:current,span:spanId})} className="link">{t('打开完整链路','Open full trace')}<ArrowRight size={14}/></a>}
      </div>}
      {trace&&<Tabs items={[[ 'chat',t('对话与质量','Chat & quality')],['path',t('调用链','Spans')+' · '+trace.spans.length],
        ['compare',t('版本对照','Compare')]]} current={current}
        choose={id=>change({tab:id})}/>}
    </header>
    <div key={current} className={styles.body}>
      <Problem error={error} retry={retry}/>
      {!trace&&!error?<Busy/>:trace&&<Suspense fallback={<Busy/>}>
        {current==='chat'?<Overview trace={trace} select={id=>change({tab:'path',span:id})}/>:
         current==='compare'?<TraceCompare trace={trace} compare={compare} change={id=>change({tab:'compare',compare:id})} enqueue={enqueue}/>:
         <TraceWaterfall trace={trace} selected={span} select={id=>change({tab:'path',span:id})}/>}
        <details className={styles.raw}>
          <summary>{t('技术字段与原始载荷','Technical details and raw payload')}</summary>
          <div className="row small break">Trace ID <code>{trace.traceId}</code><CopyButton value={trace.traceId}/></div>
          <Fold value={trace}><CodeBlock value={trace}/></Fold>
        </details>
      </Suspense>}
    </div>
    {modal&&<Suspense fallback={<Busy/>}><AddToDataset traceId={traceId} spanId={spanId} close={()=>setModal(false)}
      done={()=>{setModal(false);retry();toast(t('已加入评测集草稿','Added to the dataset draft'));}}/></Suspense>}
  </section>;
}
function Overview({trace,select}:{trace:Trace;select:(id:string)=>void}) {
  const {t}=useLang();
  const meta=object(trace.metadata);
  const timed=trace.spans.filter(s=>s.parentSpanId&&s.elapsedMs!=null&&!s.attributes['timing.unavailable']&&s.kind!=='agent');
  const slow=timed.sort((a,b)=>b.elapsedMs!-a.elapsedMs!)[0];
  const failed=trace.spans.find(s=>s.status==='ERROR');
  const lookups=trace.spans.filter(s=>s.kind==='retrieval');
  const empty=lookups.find(s=>{
    const docs=object(s.output).documents??s.output;
    return Array.isArray(docs)&&!docs.length;
  });
  const primary=failed||empty||slow;
  const highlights=primary?.spanId;
  const lookup=lookups.find(s=>s.name==='lookup')??lookups[0];
  const assets=Array.isArray(meta.artifacts)&&meta.artifacts.length>0;
  return <>
    <div className={styles.summary}>
      {typeof meta.platform==='string'&&<b>{meta.platform}</b>}
      {trace.agentId&&trace.name!==trace.agentId&&<b>{trace.name}</b>}
      {trace.parentTraceId&&<a href={href('traces',{trace:trace.parentTraceId})}>{t('查看上一步','Previous step')}</a>}
      <span>{dateTime(trace.startMs)}</span>
      <span>{t('总耗时','Total')} {duration(trace.elapsedMs)}</span>
      {trace.queueWaitMs!=null&&<span>{t('排队','Queue')} {duration(trace.queueWaitMs)}</span>}
      {trace.ttftMs!=null&&<span title={t('优先展示根节点上报的首字时间，否则从链路开始算到第一个有时间戳的生成首字。','Reported root TTFT, or time from trace start to the first recorded generation token.')}>{t('首字','TTFT')} {duration(trace.ttftMs)}</span>}
      {trace.inputTokens!=null&&<span>Token ↑ {number(trace.inputTokens)} ↓ {number(trace.outputTokens)}</span>}
      {trace.costAmount!=null&&<span>{trace.costCurrency} {number(trace.costAmount,6)}</span>}
      {trace.model&&<span>{trace.model}</span>}
    </div>
    {trace.datasets.length>0&&<div className={styles.datasets}>{trace.datasets.map(d=>
      <a key={d.id} href={href('datasets',{dataset:d.id})}><Badge tone="purple"><Database size={12}/>{d.name}</Badge></a>)}</div>}
    <TraceQuality trace={trace}/>
    {!!trace.metadata.requestTrace&&<TraceChat input={trace.input} output={trace.output}/>}
    {(trace.analysis||trace.related)&&<TraceDiagnosis key={trace.traceId} trace={trace} select={select}/>}
    {(primary||lookup)&&<div className={styles.insight}>
      {primary&&<button onClick={()=>select(highlights!)} className={failed?'danger':''}>
        {failed?t('异常节点','Failed span'):empty?t('检索返回为空','No documents'):t('耗时最长的子步骤','Slowest child step')}
        <strong className="truncate">{primary.name}</strong> {duration(primary.elapsedMs)} <ArrowRight size={13}/>
      </button>}
      {lookup&&lookup!==primary&&<button onClick={()=>select(lookup.spanId)}>{t('知识检索','Retrieval')} {lookups.length}{t(' 个节点',lookups.length===1?' span':' spans')}<ArrowRight size={13}/></button>}
    </div>}
    {trace.errorCode&&<div className="problem">{trace.errorCode}</div>}
    {!!trace.truncated&&<p className="small danger">{t('此记录在采集时已截断，部分内容不可见。','Part of this record was truncated during ingestion.')}</p>}
    {!trace.metadata.requestTrace&&<TraceChat input={trace.input} output={trace.output}/>}
    {assets&&<Payload input={null} output={{artifacts:meta.artifacts}} kind="artifact"/>}
    {trace.tags?.length>0&&<div className={styles.tags}>{trace.tags.map((tag,i)=><Badge key={i}>{pretty(tag)}</Badge>)}</div>}
  </>;
}
