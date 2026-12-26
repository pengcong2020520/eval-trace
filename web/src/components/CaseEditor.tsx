import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, Plus, Trash2 } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { object, pretty, useLang } from '../lib/i18n';
import type { Dataset, RedGreen, Sample } from '../lib/types';
import { type Scenario } from '../lib/sandbox';
import { useWorkspace } from '../lib/context';
import { Problem, Busy, Badge, CodeBlock } from './Shared';
import { RedGreenResult, SplitOptions } from './CaseFields';
import styles from '../pages/Datasets.module.css';

function parse(text:string) {
  try {return JSON.parse(text) as unknown;}catch{throw new ApiError('INVALID_JSON');}
}
function record(text:string) {
  const value=parse(text);
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ApiError('INVALID_ASSERTIONS');
  return object(value);
}

interface Props {
  dataset:Dataset;sample?:Sample;close:()=>void;saved:(s:Sample|null)=>void;trace:(s:Sample)=>void;
}
export default function CaseEditor({dataset,sample,close,saved,trace}:Props) {
  const {t}=useLang(),{health}=useWorkspace();
  const prior=object(sample?.expected);
  const readonly=!!sample?.versionId;
  const [raw,setRaw]=useState(sample!=null&&typeof sample.input!=='string');
  const [input,typeInput]=useState(pretty(sample?.input));
  const [bad,typeBad]=useState(pretty(prior.failedOutput));
  const [good,typeGood]=useState(pretty(prior.correctedOutput));
  const [assertions,edit]=useState(pretty(sample?.assertions??{}));
  const [advanced,setAdvanced]=useState(false);
  const [error,setError]=useState<unknown>();
  const [verifyError,setVerifyError]=useState<unknown>();
  const [verified,result]=useState<RedGreen>();
  const [pending,setPending]=useState(false),[saving,setSaving]=useState(false);
  const [deleting,confirm]=useState(false);
  const [phrase,write]=useState(''),[rule,choose]=useState('mustInclude');
  const route='/api/v1/datasets/'+dataset.id+'/items';
  const baseSplit=dataset.kind==='calibration'?'dev':dataset.kind==='capability'?'capability':'regression';
  const prompt=()=>raw?parse(input):input;
  let structured:Record<string,unknown>={},rules:Record<string,unknown>={};
  try {if(raw)structured=record(input);}catch{/* Keep invalid JSON editable. */}
  try {rules=record(assertions);}catch{/* Report syntax errors on verification or save. */}
  const field=typeof structured.prompt==='string'?'prompt':typeof structured.text==='string'?'text':'';
  const simple=!raw||!!field;
  const ruleLabels:Record<string,string>={mustInclude:t('必须包含','Must include'),mustExclude:t('不得包含','Must exclude'),
    atMostOnce:t('最多一次','At most once'),regex:t('正则表达式','Regular expression'),jsonSchema:t('结构校验','JSON Schema'),
    budgetLimits:t('预算限制','Budget'),toolContract:t('工具约束','Tools'),expectedStatus:t('预期状态','Expected status')};
  const sameExpected=bad===pretty(prior.failedOutput)&&good===pretty(prior.correctedOutput);
  const expected=sameExpected?sample?.expected??null:{...prior,failedOutput:bad,correctedOutput:good};
  const canVerify=Boolean(input.trim()&&bad!==good&&good.trim()&&assertions.trim()!=='{}');
  useEffect(()=>{
    result(undefined);setVerifyError(undefined);
    if(!canVerify||readonly){setPending(false);return;}
    const ctl=new AbortController();
    setPending(true);
    const timer=setTimeout(async()=>{
      try {
        const res=await api<RedGreen>(route+'/verify',{body:{input:raw?parse(input):input,failedOutput:bad,correctedOutput:good,
          assertions:record(assertions)},signal:ctl.signal});
        if(!ctl.signal.aborted)result(res);
      }catch(e){if(!ctl.signal.aborted)setVerifyError(e);}finally{if(!ctl.signal.aborted)setPending(false);}
    },350);
    return ()=>{clearTimeout(timer);ctl.abort();};
  },[route,input,raw,bad,good,assertions,canVerify,readonly]);
  function append() {
    try {
      const current=record(assertions);
      const old=current[rule];
      if(old&&!Array.isArray(old))throw new ApiError('INVALID_ASSERTIONS');
      current[rule]=[...new Set([...(Array.isArray(old)?old:[]),phrase.trim()])];
      edit(pretty(current));write('');setError(undefined);
    } catch(e){setError(e);}
  }
  async function example() {
    setError(undefined);
    try {
      const {regressionExample:sample,...input}=await api<Scenario>('/demo-scenario');
      if(!input.prompt||!sample)throw new ApiError('DEMO_UNAVAILABLE');
      const {failedOutput,correctedOutput,assertions}=sample;
      setRaw(true);setAdvanced(false);typeInput(pretty(input));
      typeBad(t(failedOutput.zh,failedOutput.en));typeGood(t(correctedOutput.zh,correctedOutput.en));
      edit(pretty(assertions));
    }catch(e){setError(e);}
  }
  async function submit(form:FormData) {
    setSaving(true);setError(undefined);
    try {
      const values:Record<string,unknown>={itemKey:form.get('itemKey'),split:form.get('split'),input:prompt(),expected,
        tags:String(form.get('tags')).split(/[,，]/).map(s=>s.trim()).filter(Boolean),assertions:record(assertions)};
      const body=Object.fromEntries(Object.entries(values).filter(([key,value])=>!sample||
        JSON.stringify(sample[key as keyof Sample])!==JSON.stringify(value)));
      if(sample&&!Object.keys(body).length){close();return;}
      saved(await api<Sample>(route+(sample?'/'+sample.id:''),{method:sample?'PATCH':'POST',body}));
    }catch(e){setError(e);}finally{setSaving(false);}
  }
  async function remove() {
    if(!sample)return;
    setSaving(true);setError(undefined);
    try {await api(route+'/'+sample.id,{method:'DELETE'});saved(null);}
    catch(e){setError(e);}finally{setSaving(false);}
  }
  return <form className={'column '+styles.editor} onSubmit={e=>{e.preventDefault();if(!readonly&&!saving)void submit(new FormData(e.currentTarget));}}>
    <div className="row spread wrap">
      <h3>{readonly?t('版本中的用例','Snapshot case'):sample?t('编辑用例','Edit case'):t('新建用例','New case')}</h3>
      {sample?.sourceTraceId&&<button type="button" className="link" onClick={()=>trace(sample)}>
        {t('来源链路','Source trace')}<ArrowUpRight size={14}/></button>}
      {!sample&&health.mode==='replay'&&health.capabilities?.regressionExample&&<button type="button" className="link" onClick={example}>{t('填入可运行的回放示例','Use runnable replay example')}</button>}
      {readonly&&<Badge>{t('快照只读','Read only')}</Badge>}
    </div>
    <div className={styles.meta}>
      <label className="field">{t('用例标识','Case key')}<input name="itemKey" maxLength={160} required disabled={readonly} defaultValue={sample?.itemKey}/></label>
      <label className="field">{t('数据划分','Split')}<select name="split" disabled={readonly} defaultValue={sample?.split||baseSplit}><SplitOptions/></select></label>
      <label className="field">{t('标签','Tags')}<input name="tags" placeholder={t('用逗号分隔','Comma separated')} disabled={readonly} defaultValue={sample?.tags.join(', ')}/></label>
    </div>
    <div className="row spread">
      <b className="small">{t('输入','Input')}</b>
      <button className="link" type="button" aria-expanded={advanced||!simple} disabled={!simple} onClick={()=>setAdvanced(!advanced)}>
        {advanced&&simple?t('返回文本','Plain text'):t('编辑结构化输入','Structured input')}</button>
    </div>
    {(advanced||!simple)&&<label className="check-line"><input type="checkbox" checked={raw} disabled={readonly}
      onChange={e=>setRaw(e.target.checked)}/>{t('以 JSON 解析','Parse as JSON')}</label>}
    <textarea rows={advanced||!simple?5:2} aria-label={t('用户输入','User input')} required readOnly={readonly}
      value={field&&!advanced?String(structured[field]):input} onChange={e=>typeInput(field&&!advanced?pretty({...structured,[field]:e.target.value}):e.target.value)}/>
    {field&&!advanced&&<div className="small quiet break">
      {Array.isArray(structured.attachments)&&<span>{t('附件','Attachments')} · {structured.attachments.map(f=>pretty(object(f).path)).join(', ')} </span>}
      {typeof structured.revision==='string'&&<span>{t('修订','Revision')} · {structured.revision}</span>}
    </div>}
    <div className="form-grid">
      <label className="field">{t('原回答','Original response')}<textarea rows={3} readOnly={readonly} value={bad} onChange={e=>typeBad(e.target.value)}/></label>
      <label className="field">{t('修正回答','Corrected response')}<textarea rows={3} readOnly={readonly} value={good} onChange={e=>typeGood(e.target.value)}/></label>
    </div>
    {sample?.expected!=null&&!(prior.failedOutput!=null||prior.correctedOutput!=null)&&<CodeBlock value={sample.expected} label={t('预期结果','Expected')}/>}
    <div className="row spread wrap"><h4>{t('L1 规则断言','L1 assertions')}</h4>
      {!readonly&&<span className="small quiet">{t('原回答应失败，修正回答应通过。','The original should fail and the correction should pass.')}</span>}</div>
    {!readonly&&<div className={styles.builder}>
      <select aria-label={t('断言类型','Assertion type')} value={rule} onChange={e=>choose(e.target.value)}>
        <option value="mustInclude">{t('必须包含','Must include')}</option><option value="mustExclude">{t('不得包含','Must exclude')}</option>
        <option value="atMostOnce">{t('最多出现一次','At most once')}</option>
      </select>
      <input aria-label={t('匹配文字','Phrase')} value={phrase} onChange={e=>write(e.target.value)} onKeyDown={e=>{
        if(e.key==='Enter'){e.preventDefault();if(phrase.trim())append();}
      }}/>
      <button className="button" type="button" disabled={!phrase.trim()} onClick={append}><Plus size={14}/>{t('加入规则','Add rule')}</button>
    </div>}
    <div className="actions">{Object.entries(rules).map(([key,value])=>
      <div className={styles.rule} key={key}>
        <b>{Object.hasOwn(ruleLabels,key)?ruleLabels[key]:key}</b>
        <span className="truncate">{Array.isArray(value)?value.map(pretty).join(', '):pretty(value)}</span>
        {!readonly&&<button type="button" aria-label={t('移除规则 ','Remove rule ')+key} onClick={()=>{
          const next={...rules};delete next[key];edit(pretty(next));
        }}>×</button>}
      </div>)}</div>
    <details className={styles.advanced}>
      <summary>{t('高级规则与 JSON','Advanced rules and JSON')}</summary>
      <textarea rows={5} aria-label={t('断言 JSON','Assertion JSON')} className="mono" spellCheck={false} readOnly={readonly}
        value={assertions} onChange={e=>edit(e.target.value)}/>
    </details>
    {pending&&<Busy label={t('正在验证两段回答…','Checking both responses…')}/>}
    {verified&&<RedGreenResult result={verified}/>}<Problem error={verifyError}/><Problem error={error}/>
    {!readonly&&sample?.status==='reviewed'&&<p className="small quiet">{t('只改划分或标签会保留审核状态。改动内容后需要重新审核。','Only split and tag changes preserve review status.')}</p>}
    <div className="row wrap">
      {sample&&!readonly&&(deleting?<><button type="button" className="button destructive" disabled={saving} onClick={remove}>
        {t('确认删除草稿用例','Confirm delete draft')}</button>
        <button type="button" className="link" onClick={()=>confirm(false)}>{t('保留','Keep')}</button></>:
        <button type="button" className="button dense" onClick={()=>confirm(true)}><Trash2 size={14}/>{t('删除','Delete')}</button>)}
      <span className="grow"/>
      <button type="button" className="button" onClick={close}>{t('关闭','Close')}</button>
      {!readonly&&<button className="button primary" disabled={saving||pending}><Check size={15}/>{t('保存用例','Save case')}</button>}
    </div>
  </form>;
}
