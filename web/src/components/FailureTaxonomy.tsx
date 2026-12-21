import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../lib/context';
import { useLang } from '../lib/i18n';
import { useAbortableFetch } from '../lib/hooks';
import { taxonomyPath } from '../lib/review';
import type { Category, Taxonomy } from '../lib/review';
import { Badge, Busy, Dialog, Empty, Problem } from './Shared';
import SaturationMeter from './SaturationMeter';
import styles from '../pages/Review.module.css';

function EditCategory({value,others,close,saved}:{value:Category;others:Category[];close:()=>void;saved:()=>void}){
  const {t}=useLang();
  const [target,set]=useState(''),[busy,lock]=useState(false),[error,setError]=useState<unknown>();
  const creating=!value.id;
  async function submit(form:FormData){
    if(busy)return;
    const body={name:form.get('name'),description:form.get('description'),mergeInto:target||undefined};
    lock(true);setError(undefined);
    try {
      await api(taxonomyPath+(creating?'':'/'+value.id),{method:creating?'POST':'PATCH',body});
      saved();
    }catch(e){setError(e);}finally{lock(false);}
  }
  return <Dialog title={creating?t('新增分类','New category'):t('编辑分类 ','Edit category ')+value.id} close={close}>
    <form className="column" onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
      <label className="field">{t('分类名称','Category name')}
        <input required autoFocus name="name" maxLength={128} defaultValue={value.name}/></label>
      <label className="field">{t('适用边界与反例','When to use it and exceptions')}
        <textarea name="description" rows={4} maxLength={2048} defaultValue={value.description}/></label>
      {!creating&&<label className="field">{t('合并到','Merge into')}
        <select value={target} onChange={e=>set(e.target.value)}>
          <option value="">{t('保留独立分类','Keep separate')}</option>
          {others.map(row=><option key={row.id} value={row.id}>{row.id} · {row.name}</option>)}
        </select></label>}
      {target&&<p className="danger small">{t('合并后无法单独使用原分类，历史标签仍会保留。','Merging retires this category and keeps the original labels in history.')}</p>}
      <p className="quiet small">{t('新增、修改或合并会把连续稳定计数归零，累计首审数保留。','A change resets the stability window and keeps the total review count.')}</p>
      <Problem error={error}/>
      <div className="row">
        <span className="grow"/>
        <button type="button" className="button" onClick={close}>{t('取消','Cancel')}</button>
        <button className="button primary" disabled={busy}>{target?t('确认合并','Merge categories'):t('保存分类','Save category')}</button>
      </div>
    </form>
  </Dialog>;
}

export default function FailureTaxonomy(){
  const {t}=useLang(),toast=useToast(),{data,error,loading,retry}=useAbortableFetch<Taxonomy>(taxonomyPath);
  const [edit,setEdit]=useState<Category|null>(null);
  const active=data?.items.filter(row=>!row.mergedInto)??[],aliases=data?.items.filter(row=>row.mergedInto)??[];
  return <>
    <Problem error={error} retry={retry}/>
    {loading&&!data&&<Busy/>}
    {data&&<div className={styles.taxonomy}>
      <section className="card">
        <div className="title-row">
          <h2>{t('失效原因','Failure categories')} · {active.length}</h2>
          <button className="button primary" onClick={()=>setEdit({id:'',name:'',description:''})}>
            <Plus size={14}/>{t('新增分类','New category')}</button>
        </div>
        {!active.length&&<Empty title={t('还没有分类','No categories')}/>}
        {active.map((row,i)=><div className={styles.category} key={row.id}>
          <Badge tone="teal">{row.id}</Badge>
          <div className="grow break"><b>{row.name}</b>
            {row.description&&<p className="small quiet">{row.description}</p>}</div>
          {i<9&&<kbd>{i+1}</kbd>}
          <button className="button flat dense" onClick={()=>setEdit(row)}>
            <Pencil size={14}/>{t('编辑','Edit')}</button>
        </div>)}
        {aliases.length>0&&<details className="pad">
          <summary>{t('已合并','Merged')} · {aliases.length}</summary>
          {aliases.map(row=><p key={row.id} className="small quiet break">{row.id} {row.name} → {row.mergedInto}</p>)}
        </details>}
      </section>
      <aside className="card">
        <SaturationMeter stats={data.saturation}/>
        <p className="pad quiet small">{t('累计首审达到最低数量，且最近一段标注没有引入新类别或修改边界时，分类才算稳定。','Saturation requires a minimum review count and an uninterrupted window with no new or changed categories.')}</p>
      </aside>
    </div>}
    {edit&&<EditCategory value={edit} close={()=>setEdit(null)} others={active.filter(c=>c.id!==edit.id)}
      saved={()=>{setEdit(null);retry();toast(t('分类已保存','Category saved'));}}/>}
  </>;
}
