import { useState } from 'react';
import { ArrowLeft, ArrowUpRight, Database, Download, FileUp, Layers, Pencil, Play, Plus, Search, X } from 'lucide-react';
import { api, download, message } from '../lib/api';
import type { Collection, Dataset, Page, Sample } from '../lib/types';
import { kinds } from '../lib/types';
import { dateTime, number, shortId, useLang } from '../lib/i18n';
import { asText, messages } from '../lib/payload';
import { go, useQueryState } from '../lib/router';
import { useToast } from '../lib/context';
import { useAbortableFetch } from '../lib/hooks';
import { TraceDrawer } from '../components/TraceDetail';
import CaseEditor from '../components/CaseEditor';
import DatasetDialog from '../components/DatasetDialog';
import type { Operation } from '../components/DatasetDialog';
import { kindName, splitName, SplitOptions, Verification } from '../components/CaseFields';
import { Badge, Busy, CopyButton, Empty, IconButton, Pager, Problem, Tabs } from '../components/Shared';
import styles from './Datasets.module.css';

const listPath='/api/v1/datasets';
export default function DatasetsPage() {
  const {t}=useLang(),toast=useToast();
  const {get,update}=useQueryState();
  const id=get('dataset'),kind=get('kind'),version=get('version');
  const [dialog,open]=useState<Operation|null>(null);
  const [source,show]=useState<Sample>();
  const [busy,working]=useState(false);
  const dataset=useAbortableFetch<Collection>(id?listPath+'/'+encodeURIComponent(id):null);
  const ds=dataset.data;
  const {loading,error,data,retry}=useAbortableFetch<Page<Dataset>>(!id?listPath+'?'+new URLSearchParams({
    kind,limit:'24',offset:get('offset')||'0',
  }):null);
  const itemsPath=listPath+'/'+encodeURIComponent(id)+'/items';
  const samples=useAbortableFetch<Page<Sample>>(id?itemsPath+'?'+new URLSearchParams({
    versionId:version,split:get('split'),q:get('q'),limit:'25',offset:get('offset')||'0',
  }):null);
  const selected=get('item');
  const editing=useAbortableFetch<Sample>(selected&&selected!=='new'&&id?itemsPath+'/'+encodeURIComponent(selected):null);
  const snapshot=ds?.versions.find(v=>v.id===version);
  function openVersion(key:string) {update({version:key,offset:null,item:null,split:null,q:null});}
  function refresh() {dataset.retry();samples.retry();}
  async function exportCases(){
    working(true);
    try {
      const result=await api<string>(listPath+'/'+id+'/export?format=jsonl&versionId='+encodeURIComponent(version));
      if(typeof result!=='string')throw new Error('INVALID_EXPORT');
      download((ds?.slug||'dataset')+'-'+(snapshot?'v'+snapshot.version:'draft')+'.jsonl',result,'application/x-ndjson');
    }catch(e){toast({text:message(e,t),error:true});}finally{working(false);}
  }
  function finish(key:string,snapshotId?:string){
    const labels={new:t('评测集已创建','Dataset created'),edit:t('评测集已更新','Dataset updated'),freeze:t('版本已发布','Snapshot published'),import:t('用例已导入','Cases imported')};
    if(dialog)toast(labels[dialog]);
    open(null);refresh();go('datasets',{dataset:key,version:snapshotId});
  }
  function saved(value:Sample|null) {
    toast(value?t('用例已保存','Case saved'):t('草稿用例已删除','Draft deleted'));
    refresh();update({item:null,offset:value?null:get('offset')});
  }
  function close(){update({item:null});}
  const actions=<button className="button primary" onClick={()=>open('new')}><Plus size={15}/>{t('新建评测集','New dataset')}</button>;
  return <div className="page">
    {!id?<>
      <div className="page-head wrap">
        <div className="page-title"><h1>{t('评测集','Datasets')}</h1>{data&&<Badge>{data.total}</Badge>}</div>{actions}
      </div>
      <Tabs current={kind} choose={k=>update({kind:k,offset:null})} items={[
        ['',t('全部','All')],...kinds.map(k=>[k,kindName(k,t)] as const),
      ]}/>
      <Problem error={error} retry={retry}/>
      {loading&&!data?<Busy/>:data?.items.length?<div className={styles.grid}>
        {data.items.map(item=><button key={item.id} className={'card pad column '+styles.dataset} onClick={()=>go('datasets',{dataset:item.id,kind})}>
          <div className="row spread"><Badge tone={item.kind==='calibration'?'purple':'teal'}>{kindName(item.kind,t)}</Badge>
            <ArrowUpRight size={16}/></div>
          <h2 className="truncate">{item.name}</h2>
          {item.description&&<p className="small quiet truncate">{item.description}</p>}
          <div className="grow"/>
          <div className="row small wrap">
            <b>{number(item.itemCount)} {t('条草稿','drafts')}</b>
            <span>{item.latestVersion?'v'+item.latestVersion:t('未发布','Unpublished')}</span>
            <span className="quiet">{dateTime(item.updatedMs,true)}</span>
          </div>
        </button>)}
      </div>:data&&<div className="card">
        <Empty icon={<Database size={25}/>} title={t('还没有评测集','No datasets yet')}
          detail={t('从链路中选一次回答，或新建评测集后导入用例。','Pick a response in Traces, or create a dataset and import cases.')}>
          <button className="button" onClick={()=>go('traces')}>{t('查看链路','View traces')}</button>
        </Empty>
      </div>}
      {data&&<Pager {...data} change={offset=>update({offset})}/>}
    </>:<>
      <div><button className="link" onClick={()=>go('datasets',{kind})}><ArrowLeft size={14}/>{t('返回评测集','All datasets')}</button></div>
      {dataset.loading&&!ds&&<Busy/>}<Problem error={dataset.error} retry={dataset.retry}/>
      {ds&&<>
        <div className="page-head wrap">
          <div className="page-title wrap"><h1 className="break">{ds.name}</h1><Badge>{kindName(ds.kind,t)}</Badge>
            <IconButton label={t('修改评测集','Edit dataset')} onClick={()=>open('edit')}><Pencil size={14}/></IconButton>
          </div>
          <div className="actions">
            {!version&&<button className="button" onClick={()=>open('import')}><FileUp size={15}/>{t('导入','Import')}</button>}
            <button className="button" disabled={busy} onClick={exportCases}><Download size={15}/>{t('导出 JSONL','Export JSONL')}</button>
            {snapshot?<button className="button primary"
              onClick={()=>go('experiments',{tab:'runs',version:snapshot.id,dataset:ds.id,create:1})}><Play size={14}/>{t('运行实验','Run experiment')}</button>:
              <button className="button primary" disabled={!ds.itemCount} onClick={()=>open('freeze')}><Layers size={15}/>{t('发布新版本','Publish snapshot')}</button>}
          </div>
        </div>
        {ds.description&&<p className="quiet break">{ds.description}</p>}
        <div className={'card '+styles.list}>
          <div className={styles.toolbar}>
            <select aria-label={t('版本','Version')} value={version} onChange={e=>openVersion(e.target.value)}>
              <option value="">{t('草稿','Draft')} · {ds.itemCount}</option>
              {ds.versions.map(v=><option key={v.id} value={v.id}>v{v.version} · {v.itemCount} · {dateTime(v.createdMs,true)}</option>)}
            </select>
            <select aria-label={t('筛选划分','Filter split')} value={get('split')} onChange={e=>update({split:e.target.value,item:null,offset:null})}>
              <option value="">{t('全部划分','All splits')}</option><SplitOptions/>
            </select>
            <form className="search" key={get('q')} onSubmit={e=>{e.preventDefault();update({q:String(new FormData(e.currentTarget).get('q')).trim(),offset:null,item:null});}}>
              <Search size={15}/><input aria-label={t('搜索用例','Search cases')} type="search" name="q" maxLength={256}
                defaultValue={get('q')} placeholder={t('输入标识或内容，回车搜索','Search by key or input, then Enter')}/>
            </form>
            {get('q')&&<IconButton label={t('清空搜索','Clear search')} onClick={()=>update({q:null,offset:null})}><X size={15}/></IconButton>}
            {!version&&<button className="button" onClick={()=>update({item:'new'})}><Plus size={15}/>{t('新建用例','New case')}</button>}
          </div>
          {snapshot&&<div className={styles.snapshot}>
            <div className="row wrap">
              <Badge tone="teal">{t('只读快照','Read-only snapshot')} v{snapshot.version}</Badge>
              <span>SHA-256 · <code>{shortId(snapshot.contentSha256)}</code></span><CopyButton value={snapshot.contentSha256}/>
              <button className="link" onClick={()=>openVersion('')}>{t('返回草稿','Back to draft')}</button>
            </div>
            {snapshot.notes&&<p className="break">{snapshot.notes}</p>}
          </div>}
          {selected&&<>
            <Problem error={editing.error} retry={editing.retry}/>
            {editing.loading&&!editing.data?<Busy/>:(editing.data&&editing.data.versionId===(version||null)||selected==='new'&&!version)?
              <CaseEditor key={selected} dataset={ds} sample={editing.data} trace={show} close={close} saved={saved}/>:
              <div className="pad"><button className="link" onClick={close}>{t('该用例不在当前版本，返回列表','Case not in this version. Back to list')}</button></div>}
          </>}
          <Problem error={samples.error} retry={samples.retry}/>
          {samples.loading&&!samples.data?<Busy/>:samples.data?.items.length?<div className="table-wrap">
            <table><thead><tr><th>{t('用例与输入','Case / input')}</th><th>{t('划分','Split')}</th>
              <th>{t('断言验证','Assertions')}</th><th>{t('证据','Evidence')}</th></tr></thead>
              <tbody>{samples.data.items.map(s=><tr key={s.id} data-active={selected===s.id}>
                <td><button className={styles.caseButton} onClick={()=>update({item:s.id})}>
                  <b className="truncate">{s.itemKey}</b>
                  <span className="truncate quiet small">{messages(s.input).find(m=>m.role==='user')?.content||asText(s.input)}</span>
                </button></td>
                <td>{splitName(s.split,t)}</td>
                <td><Verification status={s.tddStatus}/>{s.status==='reviewed'&&<Badge tone="teal">{t('经人工标注','Labeled')}</Badge>}
                  {s.replayable===false&&<p className="small danger">{message('INPUT_NOT_REPLAYABLE',t)}</p>}</td>
                <td>{s.sourceTraceId?<button className="link" onClick={()=>show(s)}>{t('来源链路','Source trace')}<ArrowUpRight size={13}/></button>:'—'}</td>
              </tr>)}</tbody>
            </table>
          </div>:!samples.error&&!selected&&<Empty title={t('当前没有用例','No cases here')}
            detail={t('可在草稿添加用例，或选择其他划分。','Add a draft case or select another split.')}/>}
          {samples.data&&<Pager {...samples.data} change={offset=>update({offset,item:null})}/>}
        </div>
      </>}
    </>}
    {dialog&&<DatasetDialog operation={dialog} dataset={ds} close={()=>open(null)} done={finish}/>}
    {source?.sourceTraceId&&<TraceDrawer id={source.sourceTraceId} span={source.sourceSpanId||undefined} close={()=>show(undefined)}/>}
  </div>;
}
