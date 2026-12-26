import {useState} from 'react';
import {api,message} from '../lib/api';
import {useToast} from '../lib/context';
import {useAbortableFetch} from '../lib/hooks';
import {useLang,type Translate} from '../lib/i18n';
import {go} from '../lib/router';
import {name,type Case} from '../lib/badcases';
import {Badge,Problem} from './Shared';
import styles from './BadCases.module.css';

type Value=number|string;
type Plan={spanId:string;operator:string;etag:string;field:string;original:Value;suggested:Value;max?:number;reason?:string};
type Answer={text?:string;status?:string;checks?:{id:string;label?:string;passed:boolean}[];failed?:string[]};
interface Result {
  id:string;automatic:boolean;kind:string;spanId:string;operator?:string;field?:string;original?:Value;value?:Value;
  status:string;reason?:string;before?:Answer;after?:Answer;fixed?:string[];regressions?:string[];pending?:string[];
  reported?:string;skipped?:string[];frozenWriter?:boolean;baselineMatches?:boolean;overlap?:string[];
  steps?:{spanId:string;stage:string;changed:boolean}[];added?:string[];removed?:string[];
}
interface Studies {binding:string;plans:Plan[];results:Result[]}

const terms:Record<string,[string,string]>={
  locally_fixed:['局部验证改善','Local improvement'],unchanged:['结果未变','Unchanged'],
  no_oracle:['缺少可执行检查','No executable checks'],control_probe:['仅检查规则敏感性','Rule sensitivity only'],
  still_failed:['仍有失败项','Checks still failing'],preserved:['可复算项仍通过','Replayed checks still pass'],
  model_required:['下游需要模型推理','A model call is needed'],missing_link:['未关联实际发送路径','Missing delivery link'],
  opaque_context:['上下文拼接方式未知','Unknown context builder'],opaque_assembly:['缺少组装规则','Missing assembly rule'],
  ambiguous_wrapper:['不能唯一确定替换位置','Replacement site is ambiguous'],empty_result:['变更后无可用答复','No usable output'],
  regressed:['出现新增失败','New failures'],generate:['生成','Generate'],assemble:['组装','Assemble'],
  context:['拼接上下文','Build context'],record:['记录','Record']
};
const display=(s:string,t:Translate)=>Object.hasOwn(terms,s)?t(...terms[s]):name(s,t);

function Decision({r,traceId}:{r:Result;traceId:string}){
  const {t}=useLang();
  const paired=r.kind==='paired_generation';
  const jump=(span:string)=>go('traces',{trace:traceId,span});
  return <details className={styles.finding}>
    <summary><Badge tone={r.status==='regressed'||r.status==='stopped'?'warn':'neutral'}>{display(r.status,t)}</Badge>
      {' · '}{paired?t('历史模型对照','Imported pair'):r.automatic?t('自动实验','Automatic'):t('手动实验','Manual')}
      {' · '}{r.operator?display(r.operator,t):r.field}
      {r.value!=null&&r.field!=='prefix'&&' '+name(String(r.original),t)+' → '+name(String(r.value),t)}</summary>
    {r.reason&&<p>{display(r.reason,t)}</p>}
    {paired&&r.reported&&r.status==='unverified'&&<p>{t('原实验上报','Reported by the experiment')} · {display(r.reported,t)}</p>}
    {paired&&<p>{r.baselineMatches?t('对照文本与原生成一致','Control matches the original generation'):
      t('未复现原生成，不能据此确认根因。','Original generation not reproduced. Cause remains open.')}</p>}
    {r.frozenWriter&&<p>{t('保留原生成内容，只重算本地拼接。','The generated text was held fixed during assembly.')}</p>}
    {r.before&&r.after&&<div className={styles.compare}>
      {[r.before,r.after].map((v,i)=><div key={i}><b>{i?t('实验答复 · 未发送','Variant · unsent'):t('对照答复','Control')}</b>
        <p>{v.text||display(v.status||'unverified',t)}</p>
        {v.checks?.map((c,j)=><p key={j}>{c.passed?'✓':'×'} {c.label||c.id}</p>)}
        {v.failed?.map(id=><p key={id}>× {id}</p>)}
      </div>)}
    </div>}
    {!!r.added?.length&&<p>{t('新增条目','Added')} · {r.added.join(', ')}</p>}
    {!!r.removed?.length&&<p>{t('移除条目','Removed')} · {r.removed.join(', ')}</p>}
    {!!r.pending?.length&&<p>{t('未能复算','Unverified')} · {r.pending.join(', ')}</p>}
    <div className="actions">{r.steps?.map(s=><button key={s.spanId} className={styles.signal} onClick={()=>jump(s.spanId)}>
      {display(s.stage,t)} · {s.changed?t('已改变','Changed'):t('未改变','Same')}</button>)}
      <button className="link" onClick={()=>jump(r.spanId)}>{r.spanId}</button></div>
    {!!r.skipped?.length&&<p>{t('未复跑的裁判或策略','Judge or policy not rerun')} · {r.skipped.map(id=>
      <button key={id} className="link" onClick={()=>jump(id)}>{id}</button>)}</p>}
  </details>;
}

function Change({plan:p,run,busy}:{plan:Plan;run:(value:Value)=>void;busy:boolean}){
  const {t}=useLang(),[value,set]=useState(p.suggested);
  return <div className="actions">
    <span>{name(p.operator,t)}</span>
    {p.reason?<span>{name(p.reason,t)}</span>:<>
      {p.field==='limit'?<input type="number" min={1} max={p.max} value={value} aria-label={t('实验保留条数','Experimental limit')}
        onChange={e=>set(e.target.value?Number(e.target.value):'')}/>:<b>{name(String(p.suggested),t)}</b>}
      <button className="button" disabled={busy||value===''||value===p.original} onClick={()=>run(value)}>{t('隔离复验','Test in isolation')}</button>
    </>}
  </div>;
}

export function CauseStudies({trace:c}:{trace:Case}){
  const {t}=useLang(),toast=useToast();
  const [waiting,set]=useState(false),[seen,select]=useState('');
  const path='/api/v1/studies/'+encodeURIComponent(c.traceId);
  const {data:d,error,retry}=useAbortableFetch<Studies>(path);
  async function run(p:Plan,value:Value){
    set(true);
    try{
      const next=await api<{id:string}>(path,{body:{binding:d?.binding,change:{spanId:p.spanId,etag:p.etag,set:{[p.field]:value}}}});
      select(next.id);retry();
    }catch(e){toast({text:message(e,t),error:true});retry();}
    finally{set(false);}
  }
  return <section aria-label={t('单变量实验','Single-variable experiments')}>
    <h2>{t('只改一个条件，答复会变好吗？','What changes with one variable?')}</h2>
    <Problem error={error} retry={retry}/>
    {d&&<>
      <span className="quiet">{t('只读历史证据，不调用外部服务。局部结果不计为回归通过。','Historical evidence only. No external calls. Local results do not clear regression gates.')}</span>
      {!d.plans.length&&!d.results.length&&<p>{t('缺少可重放节点或配对证据。','No replayable step or pair.')}</p>}
      {seen&&d.results.some(r=>r.id===seen)&&<p role="status">{t('已复验，相同实验只保留一份。','Verified. Identical experiments share one result.')}</p>}
      {d.results.map(r=><Decision key={r.id} r={r} traceId={c.traceId}/>)}
      {!!d.plans.length&&<details><summary>{t('调整实验条件','Adjust one variable')}</summary>
        {d.plans.map(p=><Change key={p.spanId} plan={p} busy={waiting} run={v=>void run(p,v)}/>)}
      </details>}
    </>}
  </section>;
}
