import { useState } from 'react';
import { FlaskConical } from 'lucide-react';
import type { Collection,Dataset,Page } from '../lib/types';
import type { Experiment,Runs } from '../lib/experiments';
import { useAbortableFetch } from '../lib/hooks';
import { useLang } from '../lib/i18n';
import { go } from '../lib/router';
import { api, ApiError } from '../lib/api';
import { Badge, Busy, Dialog, Empty, Pager, Problem } from './Shared';

export default function ExperimentDialog({runs,dataset,version,close,complete,importing=false}:{
  runs:Runs;dataset?:string;version?:string;close:()=>void;
  complete:(r:Experiment|{baseline:Experiment;candidate:Experiment})=>void;importing?:boolean;
}) {
  const {t}=useLang();
  const [offset,move]=useState(0);
  const datasets=useAbortableFetch<Page<Dataset>>(importing?null:'/api/v1/datasets?limit=100&offset='+offset);
  const [picked,pick]=useState(dataset);
  const id=picked||datasets.data?.items.find(i=>i.latestVersion)?.id||datasets.data?.items[0]?.id;
  const ds=useAbortableFetch<Collection>(id&&!importing?'/api/v1/datasets/'+encodeURIComponent(id):null);
  const [snapshot,select]=useState(version);
  const active=ds.data?.versions.find(v=>v.id===snapshot)||ds.data?.versions[0];
  const [repeat,repeatBy]=useState(1),[k,setK]=useState(1);
  const [content,write]=useState(''),[error,setError]=useState<unknown>(),[pending,save]=useState(false);
  const {mode,variants}=runs.runtime;
  const total=(active?.itemCount??0)*repeat;
  async function submit(form:FormData) {
    save(true);setError(undefined);
    try {
      if(importing) {
        let data;
        try {data=JSON.parse(content);} catch {throw new ApiError('INVALID_JSON');}
        if(!data||typeof data!=='object'||Array.isArray(data))throw new ApiError('INVALID_IMPORT');
        complete(await api<Experiment|{baseline:Experiment;candidate:Experiment}>('/api/v1/experiments',{body:{...data,action:'import'}}));
      }else{
        const result=await api<Experiment>('/api/v1/experiments',{body:{
          action:'run',name:form.get('name')||undefined,versionId:active?.id,variant:form.get('variant')||undefined,repeat,k,
        }});
        complete(result);
      }
    }catch(e){setError(e);}finally{save(false);}
  }
  async function read(file:File){
    try {
      if(file.size>4194304)throw new ApiError('FILE_TOO_LARGE');
      write(await file.text());setError(undefined);
    }catch(e){setError(e);}
  }
  const title=importing?t('导入实验报告','Import report'):t('运行实验','Run experiment');
  return <Dialog title={title} close={close} footer={<>
    <button className="button" onClick={close}>{t('取消','Cancel')}</button>
    <button className="button primary" form="new-run" disabled={pending||(!importing&&(!active||runs.busy||total>200))}>
      {importing?t('导入','Import'):t('开始运行','Start run')}</button>
    </>}>
    <Problem error={error}/>
    <Problem error={datasets.error} retry={datasets.retry}/><Problem error={ds.error} retry={ds.retry}/>
    <form className="column" id="new-run" onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
      {importing?<>
        <p>{t('支持单份报告或一对基线和候选报告。外部导入只用于诊断。','Use a single report or a baseline and candidate pair. Imports are diagnostic only.')}</p>
        <input aria-label={t('报告文件','Report file')} type="file" accept=".json" onChange={e=>{
          const file=e.target.files?.[0];if(file)void read(file);
        }}/>
        <label className="field">{t('报告 JSON','Report JSON')}<textarea className="mono" rows={10} value={content}
          onChange={e=>write(e.target.value)} required placeholder='{"name":"Sample","cases":[{"id":"a","input":"Hello","output":"Hi","pass":true}]}'/></label>
      </>:<>
        <div className="row"><Badge tone={mode==='replay'?'info':'warn'}>{mode}</Badge><b>{runs.runtime.agentId}</b></div>
        {mode!=='replay'&&<p className="small danger">{t('此环境会实际调用配置的服务，可能产生费用。','This runtime calls the configured provider and may incur costs.')}</p>}
        {datasets.loading?<Busy/>:datasets.data?.items.length?<>
          <label className="field">{t('实验名称','Run name')}<input name="name" maxLength={120} placeholder={t('留空使用默认名称','Use default name if blank')}/></label>
          <label className="field">{t('评测集','Dataset')}<select value={id} onChange={e=>{pick(e.target.value);select('');}}>
            {id&&!datasets.data.items.some(d=>d.id===id)&&<option value={id}>{ds.data?.name||id}</option>}
            {datasets.data.items.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
          </select></label>
          <Pager {...datasets.data} change={n=>{move(n);pick('');select('');}}/>
          {ds.loading?<Busy/>:active?<label className="field">{t('快照','Snapshot')}
            <select value={active.id} onChange={e=>select(e.target.value)}>
              {ds.data?.versions.map(v=><option key={v.id} value={v.id}>v{v.version} · {v.itemCount} {t('条','cases')} · {v.notes}</option>)}
            </select></label>:<button type="button" className="link" onClick={()=>go('datasets',{dataset:id})}>
              {t('当前只有草稿，去发布快照','Publish a draft snapshot first')}</button>}
          {variants.length>0&&<label className="field">{t('智能体版本','Agent variant')}<select name="variant">
            {variants.map(v=><option key={v}>{v}</option>)}</select></label>}
          <div className="form-grid">
            <label className="field">{t('每条重复次数','Repeats per case')}<input type="number" min={1} max={20} required value={repeat||''}
              onChange={e=>{const n=Number(e.target.value);repeatBy(n);setK(n);}}/></label>
            <label className="field">k<input type="number" min={1} max={repeat} required value={k||''} onChange={e=>setK(Number(e.target.value))}/></label>
          </div>
          <p className={'small '+(total>200?'danger':'quiet')}>{t('计划运行','Planned trials')} · {total} / 200</p>
        </>:<Empty icon={<FlaskConical size={20}/>} title={t('先创建评测集','Create a dataset first')}>
          <button type="button" className="button" onClick={()=>go('datasets')}>{t('打开评测集','Open datasets')}</button></Empty>}
      </>}
    </form>
  </Dialog>;
}
