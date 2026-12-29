import { useMemo, useState } from 'react';
import { ArrowUpRight, ClipboardList } from 'lucide-react';
import type { ComparisonCase, Pair, Trial } from '../lib/experiments';
import type { Line } from '../lib/diff';
import { collapse, lineDiff } from '../lib/diff';
import { useAbortableFetch } from '../lib/hooks';
import { api, message } from '../lib/api';
import { duration, number, object, pretty, useLang } from '../lib/i18n';
import { href } from '../lib/router';
import { Badge, Busy, CodeBlock, Dialog, Problem, Tabs } from './Shared';
import styles from './ComparisonDrawer.module.css';

function DiffLine({row}:{row:Line}) {
  return <div data-kind={row.kind} className={styles.line}>
    <pre data-present={row.left!==undefined}><span>{row.old}</span>{row.left}</pre>
    <pre data-present={row.right!==undefined}><span>{row.next}</span>{row.right}</pre>
  </div>;
}
function OutputDiff({before,after}:{before:string;after:string}) {
  const {t}=useLang();
  const [whole,show]=useState(false),[unfold,set]=useState<number[]>([]);
  const {rows,coarse}=useMemo(()=>lineDiff(before,after),[before,after]);
  const blocks=useMemo(()=>collapse(rows),[rows]);
  const changed=rows.filter(row=>row.kind!=='same').length;
  return <div className="column">
    <div className="row spread wrap">
      <h3>{t('输出差异','Output diff')} · {number(changed)}</h3>
      <label className="check-line"><input type="checkbox" checked={whole} onChange={e=>show(e.target.checked)}/>{t('完整内容','Full output')}</label>
    </div>
    {coarse&&<p className="small quiet">{t('内容较长，仅对齐相同的开头和结尾。','Long output. Only matching prefixes and suffixes are aligned.')}</p>}
    {!rows.length?<p className="quiet">{t('两侧均未记录输出','Neither output was recorded')}</p>:<div className={styles.diff} data-testid="output-diff">
      {blocks.map((b,i)=>'skip' in b?whole||unfold.includes(b.start)?b.skip.map((row,j)=><DiffLine key={i+'-'+j} row={row}/>):
        <button key={i} className={styles.fold} onClick={()=>set([...unfold,b.start])}>
          {t('展开相同内容','Show unchanged lines')} · {b.skip.length}</button>:<DiffLine key={i} row={b}/>)}
    </div>}
  </div>;
}

function fields(trial?:Trial) {
  const values=new Map<string,{status:unknown;label:string;reason:string}>();
  for (const [i,raw] of (trial?.result.checks||[]).entries()) {
    const data=object(raw),id=pretty(data.id??data.name??data.label??i+1);
    values.set(id,{label:pretty(data.label??data.name??id),status:data.pass??data.passed,reason:pretty(data.reason??data.failure)});
  }
  return values;
}
function roleList(trial?:Trial) {
  const values=new Map<string,Record<string,unknown>>();
  for(const [index,entry] of (trial?.result.roleSteps||[]).entries()){
    const step=object(entry);
    const label=pretty(step.role??step.name??step.stage??index+1);
    const name=step.stage&&pretty(step.stage)!==label?label+' · '+pretty(step.stage):label;
    let key=name,occurrence=1;
    while(values.has(key))key=name+' #'+(++occurrence);
    values.set(key,step);
  }
  return values;
}

function Comparison({data}:{data:ComparisonCase}){
  const {t}=useLang();
  const [index,select]=useState(0),[role,choose]=useState('');
  const [status,setStatus]=useState(''),[error,setError]=useState<unknown>(),[pending,save]=useState(false);
  const a=data.baseline[index],b=data.candidate[index],trials=[a,b];
  const size=Math.max(data.baseline.length,data.candidate.length);
  const checks=trials.map(fields),names=[...new Set(checks.flatMap(m=>[...m.keys()]))];
  const roles=trials.map(roleList),keys=[...new Set(roles.flatMap(m=>[...m.keys()]))];
  const rawOutputs=trials.map((trial,i)=>role?roles[i].get(role)?.output:trial?.result.output);
  const outputs=rawOutputs.map(value=>value==null?'':pretty(value));
  async function enqueue(pair:boolean) {
    save(true);setError(undefined);setStatus('');
    try {
      const row=await api<{duplicate?:boolean}>('/api/v1/review/queue',{body:{
        traceId:pair?a.traceId:b.traceId,otherTraceId:pair?b.traceId:undefined,
      }});
      setStatus(row.duplicate?t('已在标注队列中','Already queued'):t('已送入标注队列','Queued for review'));
    } catch(e){setError(e);}finally{save(false);}
  }
  return <div className={'column '+styles.comparison}>
    {!data.paired&&data.reasons?.map(reason=><p key={reason} className="small danger">{message(reason,t)}</p>)}
    <div className="row wrap">
      {size>1&&<div className="grow">
        <select aria-label={t('第几次采样','Trial')} value={index} onChange={e=>{
          select(Number(e.target.value));choose('');setStatus('');setError(undefined);
        }}>{Array.from({length:size},(_,i)=><option key={i} value={i}>{t('采样','Trial')} {i+1} / {size}</option>)}</select>
      </div>}
      {b?.traceId&&<button className="button dense" disabled={pending} onClick={()=>enqueue(false)}>
        <ClipboardList size={14}/>{t('标注候选回答','Review candidate')}</button>}
      {data.paired&&a?.traceId&&b?.traceId&&<button className="button dense" disabled={pending} onClick={()=>enqueue(true)}>{t('送成对盲评','Queue blind pair')}</button>}
      {status&&<span className="positive small" role="status">{status}</span>}
    </div>
    <Problem error={error}/>
    <div className={styles.arms}>{trials.map((trial,i)=><div key={i}>
      <div className="row spread wrap"><h3>{i?t('候选','Candidate'):t('基线','Baseline')}</h3>
        {trial&&(trial.result.reasons?.length?<Badge tone="warn">{t('未计分','Unscored')}</Badge>:
          <Badge tone={trial.passed?'good':'bad'}>{trial.passed?t('通过','Passed'):t('失败','Failed')}</Badge>)}</div>
      {trial?<>
        {(trial.elapsedMs!=null||trial.result.totalTokens!=null)&&<span className="small quiet">
          {[trial.elapsedMs!=null?duration(trial.elapsedMs):null,trial.result.totalTokens!=null?
            number(trial.result.totalTokens)+t(' 个词元',' tokens'):null].filter(Boolean).join(' · ')}</span>}
        {trial.traceId&&<a href={href('traces',{trace:trial.traceId,tab:'path'})} className="link">
          {t('查看调用链','View spans')}<ArrowUpRight size={14}/></a>}
        {trial.sourceTraceIds?.map((trace,j)=><a key={trace} href={href('traces',{trace,tab:'path'})} className="link">
          {t('原始调用链','Original trace')} {j+1}<ArrowUpRight size={14}/></a>)}
        {Array.isArray(trial.result.failures)&&trial.result.failures.map((entry,j)=><p key={j} className="small break danger">
          {typeof entry==='string'&&/^[A-Z][A-Z0-9_]+$/.test(entry)?message(entry,t):pretty(entry)}</p>)}
      </>:<span className="quiet">{t('无对应采样','Missing trial')}</span>}
    </div>)}</div>
    <details><summary>{t('输入与规则','Inputs and rules')}</summary>
      {trials.map((trial,i)=>trial&&<CodeBlock key={i} label={i?t('候选','Candidate'):t('基线','Baseline')}
        value={{input:trial.result.input,revisionHistory:trial.result.revisionHistory,
          inputHash:trial.result.inputHash,declaredInputHash:trial.result.declaredInputHash,
          reportedInputSha256:trial.result.reportedInputSha256,inputBindingSha256:trial.result.inputBindingSha256,
          reportedTrialIndex:trial.result.reportedTrialIndex,reportedStatus:trial.result.reportedStatus,
          assertions:trial.result.assertions,scoringHash:trial.result.scoringHash,scoringEvidence:trial.result.scoringEvidence,
          tools:trial.result.tools,usage:trial.result.usage}}/>)}
    </details>
    {names.length>0&&<div className="table-wrap">
      <table><thead><tr><th>{t('规则','Assertion')}</th><th>{t('基线','Baseline')}</th><th>{t('候选','Candidate')}</th></tr></thead>
        <tbody>{names.map(name=><tr key={name}>
          <td>{(checks[0].get(name)||checks[1].get(name))?.label}</td>
          {checks.map((arm,i)=>{const entry=arm.get(name);return <td key={i}>
            {entry?.status==null?'—':entry.status?<span className="positive">{t('通过','Pass')}</span>:<span className="danger">{t('失败','Fail')}</span>}
            {entry?.reason&&<div className="small quiet">{entry.reason}</div>}</td>;})}
        </tr>)}</tbody>
      </table>
    </div>}
    {keys.length>0&&<Tabs compact current={role} choose={choose} items={[[ '',t('完整回答','Final response')],...keys.map(k=>[k,k] as const)]}/>}
    {role&&<div className={styles.arms}>{roles.map((m,i)=>{
      const step=m.get(role);
      return <div className="small" key={i}>{step?
        <>{pretty(step.status)} · {duration(typeof step.elapsedMs==='number'?step.elapsedMs:null)}
          <span>{pretty(step.skillsUsed)}</span></>:t('未记录该步骤','No matching role')}</div>;
    })}</div>}
    {rawOutputs.every(value=>value==null)
      ? <p className="small quiet">{t('没有记录回答内容，暂时无法对比。','No answers recorded for comparison.')}</p>
      : <OutputDiff key={index+':'+role} before={outputs[0]} after={outputs[1]}/>}
  </div>;
}
export default function ComparisonDrawer({pair,itemKey,close}:{pair:Pair;itemKey:string;close:()=>void}) {
  const {t}=useLang();
  const {data,error,loading,retry}=useAbortableFetch<ComparisonCase>('/api/v1/experiments/compare/case?'+new URLSearchParams({...pair,itemKey}));
  return <Dialog drawer title={t('用例对比','Case comparison')+' · '+itemKey} close={close}>
    {loading&&!data&&<Busy/>}<Problem error={error} retry={retry}/>{data&&<Comparison data={data}/>}
  </Dialog>;
}
