import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import type { Dataset, Snapshot } from '../lib/types';
import { useLang } from '../lib/i18n';
import { Dialog, Problem } from './Shared';
import { KindOptions } from './CaseFields';

export type Operation='new'|'edit'|'import'|'freeze';
export default function DatasetDialog({operation:op,dataset,close,done}:{operation:Operation;dataset?:Dataset;close:()=>void;
  done:(id:string,version?:string)=>void}) {
  const {t}=useLang();
  const [saving,setSaving]=useState(false),[error,setError]=useState<unknown>();
  const [content,write]=useState('');
  const title={new:t('新建评测集','New dataset'),edit:t('修改评测集','Edit dataset'),import:t('导入用例','Import cases'),freeze:t('发布新版本','Publish snapshot')}[op];
  const submitLabel={new:t('创建','Create'),edit:t('保存','Save'),import:t('导入','Import'),freeze:t('发布快照','Publish')}[op];
  async function submit(form:FormData) {
    setSaving(true);setError(undefined);
    try {
      const path='/api/v1/datasets',item=path+'/'+dataset?.id;
      if(op==='freeze'){
        const result=await api<Snapshot>(item+'/versions',{body:{notes:form.get('notes')}});
        done(result.datasetId,result.id);
      }else if(op==='import'){
        await api(item+'/import',{body:{content}});
        done(dataset!.id);
      }else{
        const body=Object.fromEntries(form);
        if(!body.slug)delete body.slug;
        const result=await api<Dataset>(op==='new'?path:item,{body,method:op==='new'?'POST':'PATCH'});
        done(result.id);
      }
    }catch(e){setError(e);}finally{setSaving(false);}
  }
  async function read(file:File) {
    try {
      if(file.size>4194304)throw new ApiError('FILE_TOO_LARGE');
      write(await file.text());setError(undefined);
    }catch(e){setError(e);}
  }
  return <Dialog title={title} close={close} footer={<>
    <button className="button" onClick={close}>{t('取消','Cancel')}</button>
    <button className="button primary" disabled={saving} form="dataset">{submitLabel}</button></>}>
    <form className="column" id="dataset" onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
      <Problem error={error}/>
      {op==='freeze'?<>
        <p>{t('将冻结当前草稿的全部用例和数据划分，后续修改只影响草稿。','Freeze all draft cases and splits. Later edits only affect the draft.')}</p>
        <label className="field">{t('版本备注','Version notes')}<textarea name="notes" rows={4} maxLength={1024}/></label>
      </>:op==='import'?<>
        <p>{t('每行一个 JSON 用例，最多 1,000 条。检查失败会撤销整批导入。','Paste one JSON case per line, up to 1,000. Invalid rows cancel the import.')}</p>
        <input type="file" aria-label={t('选择文件','Select file')} accept=".json,.jsonl,.ndjson" onChange={e=>{
          const file=e.target.files?.[0];if(file)void read(file);
        }}/>
        <label className="field">JSONL<textarea className="mono" rows={9} required value={content}
          placeholder={'{"itemKey":"sample","input":"Hello","assertions":{"mustInclude":["Hello"]}}'}
          onChange={e=>write(e.target.value)}/></label>
      </>:<>
        <label className="field">{t('名称','Name')}<input name="name" defaultValue={dataset?.name} required maxLength={120}/></label>
        <label className="field">{t('用途','Purpose')}<select name="kind" defaultValue={dataset?.kind||'regression'}><KindOptions/></select></label>
        <label className="field">{t('描述','Description')}<textarea name="description" rows={3} defaultValue={dataset?.description} maxLength={2048}/></label>
        <label className="field">{t('英文标识','Slug')}<input name="slug" defaultValue={dataset?.slug} maxLength={96} placeholder={t('留空自动生成','Generated when blank')}/></label>
      </>}
    </form>
  </Dialog>;
}
