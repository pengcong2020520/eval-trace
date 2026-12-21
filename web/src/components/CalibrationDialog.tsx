import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useLang } from '../lib/i18n';
import { useAbortableFetch } from '../lib/hooks';
import { evaluatorPath } from '../lib/review';
import type { Evaluator, Evaluators, Task } from '../lib/review';
import type { Collection,Dataset,Page } from '../lib/types';
import { go } from '../lib/router';
import { SplitOptions } from './CaseFields';
import { Busy, Dialog, Pager, Problem } from './Shared';

export default function CalibrationDialog({item,state,importing,close,complete}:{
  item?:Evaluator;state:Evaluators;importing:boolean;close:()=>void;
  complete:(evaluator:string,report?:string)=>void;
}){
  const {t}=useLang();
  const [offset,move]=useState(0),[chosen,pick]=useState(''),[version,setVersion]=useState('');
  const [split,select]=useState('test'),[content,write]=useState('');
  const [busy,lock]=useState(false),[error,setError]=useState<unknown>();
  const datasets=useAbortableFetch<Page<Dataset>>(importing?null:'/api/v1/datasets?limit=50&offset='+offset);
  const items=datasets.data?.items??[];
  const dataset=items.find(i=>i.id===chosen)??items.find(i=>i.kind==='calibration'&&i.latestVersion)??items.find(i=>i.latestVersion)??items[0];
  const collection=useAbortableFetch<Collection>(dataset?'/api/v1/datasets/'+dataset.id:null);
  const snapshots=collection.data?.versions??[],snapshot=snapshots.find(v=>v.id===version)??snapshots[0];
  const count=snapshot?.splitCounts[split]??0;
  const path=item?evaluatorPath+'/'+item.id+'/calibrate':evaluatorPath;
  async function submit(){
    if(busy)return;
    lock(true);setError(undefined);
    try {
      if(importing){
        let data;
        try{data=JSON.parse(content);}catch{throw new ApiError('INVALID_JSON');}
        if(!data||typeof data!=='object')throw new ApiError('INVALID_IMPORT');
        const observations=Array.isArray(data)?data:data.observations;
        if(observations&&!item)throw new ApiError('EVALUATOR_REQUIRED');
        const body={revision:item?.revision,...(observations?{observations}:{artifact:data.artifact??data})};
        const result=await api<{id:string;evaluatorId:string}>(path,{body});
        complete(result.evaluatorId,result.id);
      }else if(item&&snapshot){
        const body={revision:item.revision,versionId:snapshot.id,split};
        await api<Task>(path,{body});
        complete(item.id);
      }
    }catch(e){setError(e);}finally{lock(false);}
  }
  async function upload(file:File){
    try{
      if(file.size>4194304)throw new ApiError('FILE_TOO_LARGE');
      write(await file.text());setError(undefined);
    }catch(e){setError(e);}
  }
  return <Dialog title={importing?t('导入校准结果','Import calibration'):t('服务端重评','Re-evaluate on server')} close={close}
    footer={<>
      <button className="button" onClick={close}>{t('取消','Cancel')}</button>
      <button className="button primary" disabled={busy||(importing?!content.trim():!state.configured||state.busy||!count||count>state.limit)}
        onClick={submit}>{importing?t('导入结果','Import results'):t('开始重评','Start re-evaluation')}</button>
    </>}>
    <div className="column">
      {item&&<strong className="break">{item.name} · v{item.revision}</strong>}
      {importing?<>
        <p className="quiet small">{item?t('可导入同一评分标准的报告或人工和裁判的逐条判断。导入结果仅用于诊断。','Import a matching report or paired observations. Imports are diagnostic only.'):
          t('导入含评分标准的校准报告，或先新建裁判再导入逐条判断。','Import a calibration artifact with its rubric. Create a judge first to import individual observations.')}</p>
        <input aria-label={t('校准文件','Calibration file')} type="file" accept=".json,application/json"
          onChange={e=>{const file=e.target.files?.[0];if(file)void upload(file);}}/>
        <label className="field">{t('结果 JSON','Calibration JSON')}
          <textarea rows={9} className="mono" value={content} onChange={e=>write(e.target.value)}/></label>
        {item&&<details><summary>{t('逐条判断的格式','Observation format')}</summary>
          <pre className="small">{JSON.stringify([{id:'case-1',input:'…',candidateOutput:'…',humanPass:false,judgePass:true,note:'…',evidenceQuotes:['…']}],null,2)}</pre>
        </details>}
      </>:<>
        <Problem error={collection.error||datasets.error} retry={()=>{collection.retry();datasets.retry();}}/>
        {items.length>0&&<label className="field">{t('评测集','Dataset')}
          <select value={dataset.id} onChange={e=>{pick(e.target.value);setVersion('');}}>
            {items.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>}
        {datasets.data&&<Pager {...datasets.data} change={move}/>}
        {collection.loading||datasets.loading?<Busy/>:snapshot?<div className="form-grid">
          <label className="field">{t('固定版本','Snapshot')}<select value={snapshot.id} onChange={e=>setVersion(e.target.value)}>
            {snapshots.map(v=><option key={v.id} value={v.id}>v{v.version} · {v.itemCount}</option>)}
          </select></label>
          <label className="field">{t('数据划分','Split')}<select value={split} onChange={e=>select(e.target.value)}>
            <SplitOptions subset={['test','dev']}/>
          </select></label>
        </div>:<button className="link" onClick={()=>go('datasets',{dataset:dataset?.id})}>{t('先冻结一版人工标注集','Freeze a labeled dataset first')} →</button>}
        {snapshot&&<p className="small">{t('当前划分','Selected split')} · {count} / {state.limit} {t('条','items')}</p>}
        {snapshot&&(!count||count>state.limit)&&<p className="danger small">{t('请选择 1 到 100 条已标注的样本。','Select a split with 1 to 100 labeled answers.')}</p>}
        {(state.demo||split==='dev')&&<p className="danger small">{t('演示账号或开发集的结果只能用于诊断。','Demo accounts and Dev splits are diagnostic only.')}</p>}
        <p className="quiet small">{t('由服务端调用裁判，交换回答顺序重复评分，最多同时处理两条。请确认样本可发送给已配置的模型。','The server scores both answer orders, up to two samples at a time. Use only inputs approved for the configured model.')}</p>
      </>}
      <Problem error={error}/>
    </div>
  </Dialog>;
}
