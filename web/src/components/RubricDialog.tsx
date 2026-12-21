import { useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Evaluator } from '../lib/review';
import { evaluatorPath } from '../lib/review';
import type { Page } from '../lib/types';
import { api, message } from '../lib/api';
import { useAbortableFetch } from '../lib/hooks';
import { shortId, useLang } from '../lib/i18n';
import { Badge, Busy, Dialog, Empty, Pager, Problem, Tabs } from './Shared';
import styles from './JudgeAlignment.module.css';

interface Example {id:string;dataset:string;itemKey:string;split:'train'|'dev';input?:string;output?:string;pass?:boolean;blocked?:string}
function ExampleList({selected,change}:{selected:string[];change:(ids:string[])=>void}){
  const {t}=useLang();
  const [split,pick]=useState<'train'|'dev'>('dev'),[q,query]=useState(''),[offset,move]=useState(0);
  const {loading,error,data,retry}=useAbortableFetch<Page<Example>>(evaluatorPath+'/examples?'+
    new URLSearchParams({split,q:q.trim(),limit:'8',offset:String(offset)}));
  function toggle(id:string){change(selected.includes(id)?selected.filter(v=>v!==id):[...selected,id]);}
  return <section className={'column '+styles.examples}>
    <div className="row spread wrap">
      <b>{t('评分示例','Few-shot examples')} · {selected.length} / 8</b>
      <Tabs compact items={[['train',t('训练集','Train')],['dev',t('开发集','Dev')]] as const} current={split}
        choose={id=>{pick(id);move(0);}}/>
    </div>
    <p className="quiet small">{t('只选已标注的训练集或开发集。测试集及其重复输入不能用作示例。',
      'Use labeled Train or Dev answers. Test inputs and duplicates are blocked.')}</p>
    {!!selected.length&&<div className="row wrap">
      {selected.map(id=><button type="button" className="button dense" key={id}
        title={id} onClick={()=>toggle(id)}>{shortId(id)}<X size={12}/></button>)}
    </div>}
    <div className="search">
      <Search size={16}/>
      <input type="search" maxLength={150} value={q} aria-label={t('搜索示例','Search examples')}
        onChange={e=>{query(e.target.value);move(0);}} placeholder={t('搜索输入、用例或评测集','Search prompt, case or dataset')}/>
    </div>
    <Problem error={error} retry={retry}/>
    {loading&&!data&&<Busy/>}
    {data?.total===0&&<Empty title={t('没有可选的已标注回答','No labeled answers here')}/>}
    {data?.items.map(row=><label key={row.id} className={styles.example}>
      <input type="checkbox" checked={selected.includes(row.id)} aria-label={row.itemKey}
        disabled={!selected.includes(row.id)&&(!!row.blocked||selected.length>=8)} onChange={()=>toggle(row.id)}/>
      <div className="grow">
        <div className="row">
          <span className="truncate small quiet">{row.dataset} · {row.itemKey}</span>
          {!row.blocked&&<Badge tone={row.pass?'good':'bad'}>{row.pass?t('通过','Pass'):t('未通过','Fail')}</Badge>}
        </div>
        {row.blocked?<p className="danger small">{message(row.blocked,t)}</p>:
          <><b>{row.input}</b><p>{row.output}</p></>}
      </div>
    </label>)}
    {data&&<Pager {...data} change={move}/>}
  </section>;
}

export default function RubricDialog({item,close,saved}:{item?:Evaluator;close:()=>void;saved:(entry:Evaluator)=>void}){
  const {t}=useLang();
  const [ids,pick]=useState(item?.config.fewShotIds??[]);
  const [busy,lock]=useState(false),[error,setError]=useState<unknown>();
  async function submit(form:FormData){
    if(busy)return;
    const body={name:form.get('name'),rubric:form.get('rubric'),fewShotIds:ids,revision:item?.revision};
    setError(undefined);lock(true);
    try {saved(await api<Evaluator>(evaluatorPath+(item?'/'+item.id:''),{method:item?'PATCH':'POST',body}));}
    catch(e){setError(e);}finally{lock(false);}
  }
  return <Dialog wide title={item?t('编辑评分标准','Edit rubric'):t('新建裁判','New judge')} close={close}
    footer={<>
      <button className="button" onClick={close}>{t('取消','Cancel')}</button>
      <button className="button primary" type="submit" form="rubric-editor" disabled={busy}>
        {t('保存评分标准','Save rubric')}</button></>}>
    <form className="column" id="rubric-editor" onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
      <label className="field">{t('裁判名称','Judge name')}
        <input required name="name" autoFocus maxLength={120} defaultValue={item?.name}/></label>
      <label className="field">{t('评分标准','Rubric')}
        <textarea required name="rubric" rows={6} maxLength={16000}
          placeholder={t('写清什么算通过、什么必须拦截，以及从回答中引用哪些依据。','Define passing answers, failures and the evidence to quote.')}
          defaultValue={item?.rubric}/></label>
      {item&&<p className={item.publishedId?'danger small':'quiet small'}>
        {item.publishedId?t('保存会取消当前发布，重新校准后才能再次放行。','Saving unpublishes this judge until it is calibrated again.'):
          t('保存后生成新版本，旧版校准结果仅供回看。','Saving creates a new revision. Earlier results stay available.')}</p>}
      <ExampleList selected={ids} change={pick}/>
      <Problem error={error}/>
    </form>
  </Dialog>;
}
