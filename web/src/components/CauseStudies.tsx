import {TrustPanel,type EvaluatorTrust} from './TrustPanel';
import {GenerationReplays,type Reproduction} from './GenerationReplays';
import {SemanticRechecks,type Recheck} from './SemanticRechecks';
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
type Answer={text?:string;status?:string;checks?:{id:string;label?:string;passed:boolean|null}[];failed?:string[]};
interface Result {
  id:string;automatic:boolean;kind:string;spanId:string;operator?:string;field?:string;original?:Value;value?:Value;
  status:string;reason?:string;before?:Answer;after?:Answer;fixed?:string[];regressions?:string[];pending?:string[];
  mode?:string;control?:Answer;unstable?:string[];remaining?:string[];localChecks?:string[];scoreVersion?:string;
  reported?:string;skipped?:string[];frozenWriter?:boolean;baselineMatches?:boolean;overlap?:string[];
  steps?:{spanId:string;stage:string;changed:boolean}[];added?:string[];removed?:string[];
}
type AnswerEvidence={task?:string;retrieved:number;provided:number;state:string;quote?:string;sourceId?:string;
  lookupId:string;contextId:string;writerId:string;deliveryId:string};
interface Studies {binding:string;answer?:AnswerEvidence;trust:EvaluatorTrust;reproduction:Reproduction;rechecks:Recheck[];plans:Plan[];results:Result[]}

const terms:Record<string,[string,string]>={
  wording_sensitive:['措辞改变了规则结果','Wording changes the score'],control_drift:['相同条件复跑就已变分','Control drift'],
  directional:['仅有方向性线索','Directional evidence only'],no_effect:['未复现改善','No improvement reproduced'],
  reported_effect:['外部评分显示改善','Reported improvement'],reproduced_effect:['复现生成字段的局部影响','Local field effect reproduced'],
  control_blocked:['原条件复跑被拦截','Control blocked'],variant_blocked:['变更组被拦截','Variant blocked'],
  baseline_mismatch:['未复现原文','Original text not reproduced'],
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
      {' · '}{r.kind==='generation'?t('生成实验','Generation experiment'):paired?t('历史模型对照','Imported pair'):r.automatic?t('自动实验','Automatic'):t('手动实验','Manual')}
      {' · '}{r.operator?display(r.operator,t):r.field}
      {r.kind!=='generation'&&r.value!=null&&r.field!=='prefix'&&' '+name(String(r.original),t)+' → '+name(String(r.value),t)}</summary>
    {r.kind==='generation'&&<>
      <p>{t('只改动这一项','Single change')} · {r.original} → {r.value}</p>
      {r.control&&<p>{t('原条件复跑','Repeat under original conditions')} · {r.control.text}</p>}
      {r.control&&!r.baselineMatches&&<p>{t('复跑原文不一致，不能确认单条根因。','The control differs from delivery. Causality remains open.')}</p>}
      {!!r.unstable?.length&&<p>{t('复跑变分','Changed on repeat')} · {r.unstable.join(', ')}</p>}
      {!!r.fixed?.length&&<p>{t('失败转通过','Recovered checks')} · {r.fixed.join(', ')}</p>}
      {!!r.regressions?.length&&<p>{t('新增失败或未定','New failures or unknowns')} · {r.regressions.join(', ')}</p>}
      {r.scoreVersion&&<p>{t('外部评分版本','External scorer')} · {r.scoreVersion.slice(0,12)}</p>}
      <small>{t('本机复算的检查','Locally executable checks')} · {r.localChecks?.join(', ')||'—'}</small>
    </>}
    {r.reason&&<p>{display(r.reason,t)}</p>}
    {paired&&r.reported&&r.status==='unverified'&&<p>{t('原实验上报','Reported by the experiment')} · {display(r.reported,t)}</p>}
    {paired&&<p>{r.baselineMatches?t('对照文本与原生成一致','Control matches the original generation'):
      t('未复现原生成，不能据此确认根因。','Original generation not reproduced. Cause remains open.')}</p>}
    {r.frozenWriter&&<p>{t('保留原生成内容，只重算本地拼接。','The generated text was held fixed during assembly.')}</p>}
    {r.before&&r.after&&<div className={styles.compare}>
      {[r.before,r.after].map((v,i)=><div key={i}><b>{i?t('实验答复 · 未发送','Variant · unsent'):t('对照答复','Control')}</b>
        <p>{v.text||display(v.status||'unverified',t)}</p>
        {v.checks?.map((c,j)=><p key={j}>{c.passed==null?'?':c.passed?'✓':'×'} {c.label||c.id}</p>)}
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
  async function ingest(file?:File){
    if(!file)return;
    set(true);
    try{
      const change=JSON.parse(await file.text());
      const next=await api<{id:string}>(path+'/generation',{body:{binding:d?.binding,change}});
      select(next.id);retry();
    }catch(e){toast({text:message(e,t),error:true});}
    finally{set(false);}
  }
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
      <details><summary>{t('验证生成节点的影响','Verify a generation step')}</summary>
        <p>{t('导入一次生成字段对照，或只替换生成原文中的一处措辞。对照偏移和拦截会单列。','Import a one-field experiment or a single wording edit. Control drift and blocked attempts stay separate.')}</p>
        <label className={styles.panelFile}>{t('生成实验文件','Generation evidence file')}<input type="file" accept=".json" disabled={waiting}
          onChange={e=>{void ingest(e.target.files?.[0]);e.target.value='';}}/></label>
      </details>
      {d.answer&&<div className={styles.finding}>
        <h3>{t('回答用到了什么？','What grounded the answer?')}</h3>
        <p>{d.answer.task} · {t('检索到','Retrieved')} {d.answer.retrieved} · {t('传入模型','Provided')} {d.answer.provided}</p>
        {d.answer.state==='quote_verified'?<><p>{d.answer.sourceId} · “{d.answer.quote}”</p>
          <small>{t('已在本次提供的片段中核对引文，仍需判断是否回答了问题。','Quote found in the supplied source. Helpfulness still requires review.')}</small></>:
          <p>{d.answer.state==='no_citation'?t('未引用资料','No citation'):t('引文或生成路径无法核实','Unverified source or delivery')}</p>}
        <p>{[d.answer.lookupId,d.answer.contextId,d.answer.writerId,d.answer.deliveryId].map(id=>
          <button className="button" key={id} onClick={()=>go('traces',{trace:c.traceId,span:id})}>{id}</button>)}</p>
      </div>}
      <GenerationReplays path={path} data={d.reproduction} binding={d.binding} reload={retry}/>
      {c.report.panel&&<TrustPanel path={path} binding={d.binding} data={d.trust} items={d.rechecks} original={c.output} reload={retry}/>}
      {c.report.panel&&<SemanticRechecks path={path} binding={d.binding} items={d.rechecks} answer={c.output} reload={retry}/>}
      {!d.plans.length&&!d.results.length&&<p>{t('缺少可重放节点或配对证据。','No replayable step or pair.')}</p>}
      {seen&&d.results.some(r=>r.id===seen)&&<p role="status">{t('已复验，相同实验只保留一份。','Verified. Identical experiments share one result.')}</p>}
      {d.results.map(r=><Decision key={r.id} r={r} traceId={c.traceId}/>)}
      {!!d.plans.length&&<details><summary>{t('调整实验条件','Adjust one variable')}</summary>
        {d.plans.map(p=><Change key={p.spanId} plan={p} busy={waiting} run={v=>void run(p,v)}/>)}
      </details>}
    </>}
  </section>;
}
