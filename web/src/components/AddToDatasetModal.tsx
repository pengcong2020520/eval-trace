import { useState } from 'react';
import { api } from '../lib/api';
import { useAbortableFetch } from '../lib/hooks';
import { shortId, useLang } from '../lib/i18n';
import type { Dataset, Page, Sample } from '../lib/types';
import { splits } from '../lib/types';
import { Busy, Dialog, Pager, Problem } from './Shared';

export default function AddToDatasetModal({traceId,spanId,done,close}:{
  traceId:string;spanId?:string;close:()=>void;done:(item:Sample)=>void;
}) {
  const {t}=useLang();
  const [offset,move]=useState(0),[choice,choose]=useState('');
  const [saving,setSaving]=useState(false),[error,setError]=useState<unknown>();
  const path='/api/v1/datasets';
  const datasets=useAbortableFetch<Page<Dataset>>(path+'?limit=100&offset='+offset);
  const items=datasets.data?.items;
  const target=choice||items?.[0]?.id||'new';
  const kind=items?.find(i=>i.id===target)?.kind;
  async function submit(form:FormData) {
    setSaving(true);setError(undefined);
    try {
      let id=target;
      if (id==='new') {
        const created=await api<Dataset>(path,{body:{name:form.get('name')}});
        id=created.id;choose(id);move(0);datasets.retry();
      }
      const result=await api<Sample>(path+'/'+id+'/items/from-trace',{body:{
        traceId,spanId,itemKey:form.get('itemKey'),split:form.get('split'),
      }});
      done(result);
    } catch (e) {setError(e);} finally { setSaving(false); }
  }
  return <Dialog title={t('加入评测集','Add to dataset')} close={close} footer={<>
    <button className="button" onClick={close}>{t('取消','Cancel')}</button>
    <button className="button primary" disabled={!items||saving} type="submit" form="add-sample">{t('保存用例','Save case')}</button>
  </>}>
    <Problem error={error}/><Problem error={datasets.error} retry={datasets.retry}/>
    {!items&&!datasets.error?<Busy/>:<form className="column" id="add-sample" onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
      <div className="small quiet">{spanId?t('选中节点','Selected span'):t('完整链路','Full trace')} · <code>{shortId(spanId||traceId)}</code></div>
      <label className="field">{t('目标评测集','Dataset')}
        <select value={target} onChange={e=>choose(e.target.value)}>
          {items?.map(d=><option key={d.id} value={d.id}>{d.name} · {d.itemCount}</option>)}
          <option value="new">+ {t('新建评测集','New dataset')}</option>
        </select>
      </label>
      {datasets.data && <Pager {...datasets.data} change={n=>{move(n);choose('');}}/>}
      {target==='new' && <label className="field">{t('评测集名称','Dataset name')}<input name="name" required maxLength={120}/></label>}
      <label className="field">{t('用例标识','Case key')}
        <input required name="itemKey" maxLength={160} defaultValue={spanId?(traceId+'-'+spanId).slice(-160):traceId}/></label>
      <label className="field">{t('数据划分','Split')}
        <select key={target} name="split" defaultValue={kind==='calibration'?'dev':kind==='capability'?'capability':'regression'}>
          {splits.map(value=><option key={value}>{value}</option>)}
        </select></label>
      <p className="quiet small">{t('保存原始输入和输出到草稿，供后续编写并验证断言。','Save the input and output in a draft for adding and testing assertions.')}</p>
    </form>}
  </Dialog>;
}
