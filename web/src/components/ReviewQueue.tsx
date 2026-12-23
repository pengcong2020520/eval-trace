import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Files, FileText, RefreshCw } from 'lucide-react';
import { api, message } from '../lib/api';
import { useToast, useWorkspace } from '../lib/context';
import { useAbortableFetch, useMedia } from '../lib/hooks';
import { useHotkeys } from '../lib/hotkeys';
import { useLang } from '../lib/i18n';
import { queuePath, taxonomyPath } from '../lib/review';
import type { Question, Queue, Saved, Taxonomy } from '../lib/review';
import { go, useQueryState } from '../lib/router';
import { Badge, Busy, Empty, IconButton, Pager, Problem } from './Shared';
import SaturationMeter from './SaturationMeter';
import ReviewEditor from './ReviewEditor';
import type { EditorHandle } from './ReviewEditor';
import styles from '../pages/Review.module.css';

export default function ReviewQueue() {
  const {t}=useLang(),toast=useToast(),admin=useWorkspace().user.role==='admin';
  const {get,update}=useQueryState();
  const compact=useMedia('(max-width: 1030px)');
  const offset=Math.max(0,Number.parseInt(get('offset'))||0);
  const queue=useAbortableFetch<Queue>(queuePath+'?limit=30&offset='+offset+'&first='+encodeURIComponent(get('first')));
  const taxonomy=useAbortableFetch<Taxonomy>(admin?taxonomyPath:null);
  const [leaving,setLeaving]=useState(false),[remove,setRemove]=useState('');
  const [drafts,setDrafts]=useState<Set<string>>(new Set());
  const editor=useRef<EditorHandle>(null),list=useRef<HTMLDivElement>(null);
  const data=queue.data,rows=(data?.items??[]).filter(row=>row.id!==remove);
  const id=rows.find(row=>row.id===get('item'))?.id??rows[0]?.id;
  const index=rows.findIndex(row=>row.id===id);
  const detail=useAbortableFetch<Question>(id?queuePath+'/'+id:null);
  const count=data?.total??0;
  function refresh(){queue.retry();taxonomy.retry();}
  useEffect(()=>{
    if(data&&!queue.loading&&!data.items.length&&offset>0)update({offset:Math.max(offset-data.limit,0),item:null},true);
  },[data,queue.loading,offset]);
  useEffect(()=>{
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
    if(compact)document.querySelector('main.view')?.scrollTo(0,0);
  },[id,compact]);
  async function move(target?:string,start=offset) {
    if(leaving)return;
    setLeaving(true);
    try {
      await editor.current?.flush();
      update({item:target,offset:start||null},true);
      queue.retry();
    } catch(e){toast({text:message(e,t),error:true});}
    finally{setLeaving(false);}
  }
  function step(delta:number){
    const row=rows[index+delta];
    if(row)void move(row.id);
    else if(data&&delta>0&&offset+rows.length<count)void move(undefined,offset+data.limit);
    else if(data&&delta<0&&offset)void move(undefined,offset-data.limit);
  }
  useHotkeys(e=>{
    if(e.ctrlKey||e.metaKey||e.repeat)return;
    if(['j','k'].includes(e.key.toLowerCase())){e.preventDefault();step(e.key.toLowerCase()==='j'?1:-1);}
  });
  async function undo(queueId:string,decision:string) {
    try {
      await api(queuePath+'/'+queueId+'/undo',{body:{id:decision}});
      setRemove('');refresh();
      if(location.pathname==='/review'&&!new URLSearchParams(location.search).get('tab')){
        await move(queueId,offset);
      }
      toast(t('已撤销，该样本回到队列。','Undone. The sample is back in the queue.'));
    } catch(error){toast({text:message(error,t),error:true});}
  }
  function complete(saved:Saved){
    if(!id)return;
    const queueId=id;
    const text=saved.tdd?.passed?t('已提交，回归验证通过','Submitted · Regression verified'):t('已提交标注','Review submitted');
    toast({text,ms:saved.undoMs,action:{label:t('撤销','Undo'),run:()=>void undo(queueId,saved.id)}});
    setRemove(id);
    setDrafts(previous=>{const next=new Set(previous);next.delete(id);return next;});
    update({item:rows[index+1]?.id??rows[index-1]?.id},true);
    refresh();
  }
  function toolbar(){
    return <div className="row spread">
      <b>{t('待标注','Pending')} · {count}</b>
      <div className="row">
        <IconButton label={t('上一条','Previous sample')+' (K)'} disabled={leaving||offset+index<=0} onClick={()=>step(-1)}>
          <ArrowUp size={14}/></IconButton>
        <IconButton label={t('下一条','Next sample')+' (J)'} disabled={leaving||offset+index>=count-1} onClick={()=>step(1)}>
          <ArrowDown size={14}/></IconButton>
        <IconButton label={t('刷新队列','Refresh queue')} onClick={()=>{refresh();detail.retry();}}><RefreshCw size={14}/></IconButton>
      </div>
    </div>;
  }
  if(queue.error&&!data)return <Problem error={queue.error} retry={refresh}/>;
  if(!data)return <Busy/>;
  const items=rows.map(({id:rowId,kind,hasDraft,prompt},i)=>{
    const Icon=kind==='pairwise'?Files:FileText;
    const name=kind==='pairwise'?t('成对盲评','A/B review'):t('单条盲审','Single review');
    return <button key={rowId} aria-current={rowId===id} disabled={leaving} onClick={()=>void move(rowId)}>
      <span className="mono tiny">{String(offset+i+1).padStart(2,'0')}</span>
      <span className="column grow">
        <span className="row tiny quiet"><Icon size={13}/>{name}</span>
        {prompt&&<span className="truncate" title={prompt}>{prompt}</span>}
      </span>
      {(!!hasDraft||drafts.has(rowId))&&<Badge tone="info">{t('草稿','Draft')}</Badge>}
    </button>;
  });
  return <>
    <Problem error={queue.error} retry={queue.retry}/>
    <div className={styles.work}>
      <section className={'card '+styles.queue}>
        <div className={styles.queueHead}>
          {toolbar()}
          <div className="row spread quiet small">
            <span>{t('我已标注','Reviewed')} {data.completed}</span>
            <span><kbd>J</kbd> <kbd>K</kbd> {t('切换','Navigate')}</span>
          </div>
        </div>
        {!compact?<div className={styles.list} ref={list}>{items}</div>:id&&
          <select aria-label={t('选择待审样本','Select sample')} value={id} onChange={e=>void move(e.target.value)}>
            {rows.map((row,i)=><option key={row.id} value={row.id}>
              {offset+i+1} · {row.kind==='single'?t('单条盲审','Single review'):t('成对盲评','A/B review')}
              {row.prompt?' · '+row.prompt:''}
              {row.hasDraft?t(' · 草稿',' · Draft'):''}
            </option>)}
          </select>}
        {count>data.limit&&<Pager offset={offset} total={count} limit={data.limit} change={n=>void move(undefined,n)}/>}
        {taxonomy.data&&!compact&&<SaturationMeter stats={taxonomy.data.saturation}/>}
      </section>
      {!id&&!queue.loading?<section className={'card '+styles.blank}><Empty icon={<CheckCircle2 size={26}/>}
        title={t('当前没有待审样本','No reviews pending')}
        detail={admin?t('从对话或实验差异中选择一条送入队列。','Queue an answer or a pair from Traces or Experiments.'):
          t('稍后可刷新队列。','Refresh the queue to check again.')}>
        {admin&&<button className="button" onClick={()=>go('traces')}>{t('查看对话','Browse traces')}</button>}
      </Empty></section>:detail.error?<section className={styles.blank}>
        <Problem error={detail.error} retry={()=>{detail.retry();refresh();}}/></section>:
        detail.data?<ReviewEditor key={detail.data.id+detail.data.binding} ref={editor} item={detail.data}
          categories={data.categories} onSave={complete} locked={leaving}
          onDraft={()=>setDrafts(prev=>prev.has(detail.data!.id)?prev:new Set([...prev,detail.data!.id]))}/>:
          <div className={styles.blank}><Busy/></div>}
      {taxonomy.data&&compact&&<div className="card"><SaturationMeter stats={taxonomy.data.saturation}/></div>}
    </div>
  </>;
}
