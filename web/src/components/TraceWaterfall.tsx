import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import type { Trace, Span } from '../lib/types';
import { dateTime, duration, number, shortId, useLang } from '../lib/i18n';
import { href } from '../lib/router';
import { domain, organize, segments, visible } from '../lib/waterfall';
import { Badge, CodeBlock, CopyButton, Empty, IconButton, Tabs } from './Shared';
import Payload from './SpanPayload';
import styles from './TraceWaterfall.module.css';

function TimeBar({s,bounds}:{s:Span;bounds:ReturnType<typeof domain>}) {
  const {t}=useLang();
  const bar=segments(s,bounds);
  if (!bar)return <span className={styles.missing}>{t('无计时','No timing')}</span>;
  const {x,w,pre,decode}=bar;
  return <svg className={styles.line} width="100%" height="16" viewBox="0 0 100 16" preserveAspectRatio="none" role="img"
    aria-label={duration(s.elapsedMs)+' TTFT '+duration(s.ttftMs)+' Decode '+duration(s.decodeMs)}>
    {[0,25,50,75,100].map(n=><line key={n} x1={n} x2={n} y1={0} y2={16} stroke="var(--rule)" strokeWidth=".45"/>)}
    <rect x={Math.min(99,x)} y="4" width={Math.max(w,1)} height="8" rx="1" fill={s.status==='ERROR'?'var(--negative)':'#acbdc9'}/>
    {pre>0&&<rect x={x} y="4" width={pre} height="8" rx=".7" fill="var(--teal-light)"/>}
    {decode>0&&<rect x={x+pre} y="4" width={decode} height="8" rx=".7" fill="var(--teal)"/>}
  </svg>;
}

function NodeInfo({s}:{s:Span}) {
  const {t}=useLang();
  const [mode,setMode]=useState<'content'|'raw'>('content');
  return <section className={styles.node} data-testid="node-info">
    <div className="row spread wrap">
      <div className="row grow"><h3 className="truncate" title={s.name}>{s.name}</h3>
        <Badge tone={s.status==='ERROR'?'bad':'teal'}>{s.kind}</Badge></div>
      <Tabs compact items={[[ 'content',t('内容','Content')],['raw','JSON']]} current={mode} choose={setMode}/>
    </div>
    <div className="row small wrap quiet">
      <span>Span ID</span><code>{s.spanId}</code><CopyButton value={s.spanId}/>
    </div>
    <div className={styles.metrics}>
      {[[t('耗时','Duration'),duration(s.elapsedMs)],[t('首字耗时','TTFT'),duration(s.ttftMs)],
        [t('生成耗时','Decode'),duration(s.decodeMs)],[t('输入 / 输出词元','Tokens in / out'),number(s.inputTokens)+' / '+number(s.outputTokens)]].map(
          ([name,value])=><div key={name}><span className="quiet small">{name}</span><b>{value}</b></div>)}
    </div>
    {s.model&&<p className="quiet small break">{s.model}</p>}
    {(s.errorCode||s.statusMessage)&&<p className="danger break">{s.errorCode} {s.statusMessage}</p>}
    {!!s.truncated&&<Badge tone="warn">{t('内容已截断','Payload truncated')}</Badge>}
    <Payload input={s.input} output={s.output} kind={s.kind} raw={mode==='raw'}/>
    <details className={styles.meta}><summary>{t('节点属性与关联链路','Attributes and linked traces')}</summary>
      {s.links.map((link,i)=>link?.traceId&&typeof link.traceId==='string'?
        <a key={i} href={href('traces',{trace:link.traceId,span:link.spanId,tab:'path'})}>
          {t('关联链路','Linked trace')} · {shortId(link.traceId)}</a>:null)}
      <CodeBlock value={{parentSpanId:s.parentSpanId,status:s.status,start:s.attributes['timing.unavailable']?null:dateTime(s.startMs),
        bytes:s.payloadBytes,cost:s.costAmount,currency:s.costCurrency,attributes:s.attributes,links:s.links}}/>
    </details>
  </section>;
}

export default function TraceWaterfall({trace,selected,select}:{trace:Trace;selected?:string;select:(id:string)=>void}) {
  const {t}=useLang();
  const tree=useMemo(()=>organize(trace.spans),[trace.spans]);
  const bounds=useMemo(()=>domain(trace.spans),[trace.spans]);
  const [hidden,hide]=useState(new Set<string>());
  const [filter,filterBy]=useState<'all'|'retrieval'|'generation'|'errors'>('all');
  const current=useRef<HTMLButtonElement>(null);
  const items=visible(tree,filter==='all'?hidden:new Set()).filter(n=>
    filter==='all'||(filter==='errors'?n.span.status==='ERROR':n.span.kind===filter));
  const selectedNode=items.find(n=>n.span.spanId===selected)?.span;
  const active=selectedNode??items[0]?.span;
  const labels:Record<string,string>={lookup:t('检索','Search'),context:t('组装上下文','Context'),plan:t('规划','Plan'),
    scope:t('知识范围','Scope'),fulltext:t('全文匹配','Full text'),rank:t('排序','Rank'),screen:t('筛选','Screen'),
    profile:t('画像','Profile'),write:t('生成回答','Response'),validate:t('校验','Validation'),policy:t('策略检查','Policy')};
  useEffect(()=>{
    const row=current.current?.parentElement, viewport=row?.parentElement;
    if(!row||!viewport)return;
    const rect=row.getBoundingClientRect(),box=viewport.getBoundingClientRect();
    if (rect.top<box.top||rect.bottom>box.bottom)viewport.scrollTop+=rect.top-box.top-viewport.clientHeight/2+rect.height/2;
  },[active?.spanId,filter]);
  function changeFilter(value:typeof filter) {
    filterBy(value);hide(new Set());
    const match=tree.find(n=>value==='all'||(value==='errors'?n.span.status==='ERROR':n.span.kind===value));
    if(match)select(match.span.spanId);
  }
  function toggle(id:string,depth:number,index:number) {
    const next=new Set(hidden);
    if(next.has(id))next.delete(id);
    else {
      next.add(id);
      for(let j=index+1;j<items.length&&items[j].depth>depth;j++)
        if(items[j].span===active) select(id);
    }
    hide(next);
  }
  return <div className="column">
    <div className="row spread wrap">
      <Tabs compact current={filter} choose={changeFilter} items={[
        ['all',t('全部','All')+' '+tree.length],['retrieval',t('知识检索','Retrieval')],
        ['generation',t('模型','Model')],['errors',t('异常','Errors')],
      ]}/>
      <div className={styles.legend}><i/>{t('首字','TTFT')}<i/>{t('生成','Decode')}<i/>{t('总耗时','Total')}</div>
    </div>
    {selected&&filter==='all'&&!tree.some(n=>n.span.spanId===selected)&&<p className="small danger">
      {t('未找到指定节点，已展示首个节点。','Unknown span. Showing the first instead.')}</p>}
    {items.length?<div className={styles.tree} data-testid="waterfall">
      {items.map(({span:s,depth,children,broken,note},index)=>{
        const title=Object.hasOwn(labels,s.name)?labels[s.name]+' · '+s.name:s.name;
        const warning=note==='Outside parent interval'?t('超出父节点计时间隔',note):t('父节点缺失、重复或循环',note);
        return <div className={styles.nodeRow} data-active={s===active} key={s.spanId}>
          {filter==='all'&&<svg width={Math.min(depth,5)*11} height="1" aria-hidden="true"/>}
          {children&&filter==='all'?<IconButton className={styles.toggle} label={(hidden.has(s.spanId)?t('展开 ','Expand '):t('收起 ','Collapse '))+s.name}
            aria-expanded={!hidden.has(s.spanId)} onClick={()=>toggle(s.spanId,depth,index)}>
              {hidden.has(s.spanId)?<ChevronRight size={14}/>:<ChevronDown size={14}/>}
            </IconButton>:<span className={styles.indent}/>}
          <button type="button" ref={s===active?current:null} className={styles.item} title={title+' · '+s.spanId+(broken?' · '+warning:'')}
            onClick={()=>select(s.spanId)} aria-pressed={s===active} data-kind={s.kind}>
            <span className={styles.nodeName}>
              {broken?<AlertTriangle size={13} className="danger" aria-label={warning}/>:
                <i className={styles.indicator} data-failed={s.status==='ERROR'}/>}
              <span className="truncate">{title}</span>
            </span>
            <TimeBar s={s} bounds={bounds}/><span className={styles.time}>{duration(s.elapsedMs)}</span>
          </button>
        </div>;
      })}
    </div>:<Empty title={t('没有匹配的节点','No matching spans')}/>}
    {active&&<NodeInfo key={active.spanId} s={active}/>}
  </div>;
}
