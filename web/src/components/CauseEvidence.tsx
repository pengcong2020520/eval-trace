import type {Translate} from '../lib/i18n';
import {useLang} from '../lib/i18n';
import {go,useQueryState} from '../lib/router';
import {gateLabel,name} from '../lib/badcases';
import {Badge} from './Shared';
import styles from './BadCases.module.css';

type Point={spanId:string;stage:string;sequence:number;status?:string;level?:string};
export interface Explanation {
  traceId:string;sessionId:string;taskId:string;generationAttempts:number;receiptId?:string;
  knowledge?:{spanId?:string;state:string;selected?:number;provided?:number}|null;
  quoteSources?:{state:string;spanId?:string}[];
  guidance?:{spanId:string;digest:string}|null;
  first:Point|null;alternatives:{code:string;spanId:string}[];checkpoints:Point[];
  targets:{id:string;spanId:string;label:string;linked:string[];unbound:boolean}[];
  missing:{stage:string;spanId:string;field:string}[];
  retrieved?:{selectionId?:string;contextId?:string;writerId?:string;provided:number|null;selected:number|null;
    cited:number|null;omitted:string[]|null;unsupported:string[]|null};
  controls:{layer:string;verdict:string;rows:{reason:string;id:string;label:string;spanId:string}[];invalid:string[]}[];
  stability:{planId?:string;status:string;reported:string;repeat?:number;reason?:string;failed:number;trials:{trial:number;result?:string;business?:string;traceId:string}[]};
}

const names:Record<string,[string,string]>={
  generation_effect:['生成输入的局部影响','Local generation effect'],
  explicit:['有明确来源 ID','Explicit source ID'],broken:['来源 ID 无效','Invalid source ID'],
  conflict:['模型输入与上下文不一致','Context and model input differ'],unverified:['未复现选择结果','Selection not reproducible'],
  ambiguous:['来源不唯一','Ambiguous source'],unbound:['缺少可核对的来源','No verifiable source'],
  content_match:['仅内容匹配，未记录来源 ID','Content match only · missing source ID'],
  opposite_verdict:['同一指标被判通过','Same check passed'],
  aggregation_gap:['子项失败，总结果却通过','A failed check was aggregated as a pass'],
  no_breakdown:['只有总分，缺少检查明细','Missing breakdown'],
  not_mapped:['清单内未见相同指标 ID','No matching check ID'],
  uncertain:['指标重复或结论不完整','Ambiguous check results'],
  caught:['门禁已拦截','Gate failed'],no_verdict:['缺少一致结论','No consistent verdict'],
  not_delivered:['未确认送达','Delivery not confirmed'],
  all_passed:['每次均通过','All runs passed'],all_failed:['每次均失败','All runs failed'],
  unstable:['结果不稳定','Mixed results'],not_scheduled:['未设置重复试验','No trial plan'],
  missing_local_judge:['缺少本机评分','Missing local ballot'],duplicate_receipt:['回执重复','Reused receipt'],
  missing_receipt:['缺少生成回执','Missing generation receipt'],unverified_delivery:['送达未核实','Unverified delivery'],
  incomplete_session:['会话不完整','Incomplete session'],
  partial_panel:['轮次未收齐','Incomplete trial panel'],mixed_conditions:['运行条件不一致','Mixed trial conditions'],
  judge:['裁判','Judge'],assessment:['业务检查','Assessment'],policy:['发送前检查','Policy'],select:['知识筛选','Selection']
};
const label=(s:string,t:Translate)=>Object.hasOwn(names,s)?t(...names[s]):name(s,t);

export function CauseEvidence({data:a,gates}:{data:Explanation;gates:[string,string][]}){
  const {t}=useLang(),{update}=useQueryState();
  const open=(span?:string)=>go('traces',{trace:a.traceId,span});
  const l3=a.stability,r=a.retrieved;
  const diagnostic=(layer:string)=><p>{t('本轮诊断','Request diagnostic')} · {gateLabel(gates.find(([key])=>key===layer)?.[1],t)}</p>;
  return <section>
    <h2>{t('答复从哪里开始偏离','Where the response diverged')}</h2>
    {a.first?<div className="actions"><Badge tone="warn">{label(a.first.level!,t)}</Badge>
      <button className="link" onClick={()=>open(a.first!.spanId)}>{t('最早可见偏差','First observed divergence')} · {a.first.sequence} {label(a.first.stage,t)}</button>
    </div>:<p className="quiet">{t('现有证据不能确定首次偏差。以下线索需要对照验证。','The first divergence is unconfirmed. Test these leads with a control.')}</p>}
    {!!a.alternatives.length&&<span>{t('待验证的假设','Hypotheses')} · {[...new Set(a.alternatives.map(c=>label(c.code,t)))].join(' · ')}</span>}
    <div className="actions">{a.checkpoints.map(n=><button className={styles.signal} key={n.spanId}
      onClick={()=>open(n.spanId)}>{n.sequence} {label(n.stage,t)} {n.status==='ERROR'?'×':''}</button>)}</div>
    {a.knowledge&&<p>{t('知识选择到模型输入','Selection to model input')} · {label(a.knowledge.state,t)}
      {a.knowledge.spanId&&<button className="link" onClick={()=>open(a.knowledge!.spanId)}>{a.knowledge.spanId}</button>}
    </p>}
    {!!a.quoteSources?.length&&<div className="actions">
      {t('双评引文来自以下节点，尚不能证明根因','Quote sources only · causality unconfirmed')}
      {a.quoteSources.map((q,i)=>q.spanId?<button key={i} className="link" onClick={()=>open(q.spanId)}>
        #{i+1} {label(q.state,t)} · {q.spanId}</button>:<span key={i}>{label(q.state,t)}</span>)}
    </div>}
    {a.guidance&&<button className="link" onClick={()=>open(a.guidance!.spanId)}>
      {t('上下文指令摘要','Context instruction digest')} · {a.guidance.digest.slice(0,12)}</button>}
    {!!r?.omitted?.length&&<button className="link" onClick={()=>open(r.contextId)}>{t('选中但未传入的片段','Selected but not supplied')} · {r.omitted.join(', ')}</button>}
    {!!r?.unsupported?.length&&<button className="link" onClick={()=>open(r.writerId)}>{t('找不到依据的引用','Unsupported citations')} · {r.unsupported.join(', ')}</button>}
    <details><summary>{t('核对调用证据','Inspect evidence')} · {a.generationAttempts} {t('次生成','generations')}</summary>
      <p>Session · {a.sessionId}<br/>Trace · {a.traceId}<br/>{t('业务任务','Task')} · {a.taskId}</p>
      {a.missing.map((m,i)=><p key={i}>{t('未核实关联','Unverified link')} · {label(m.stage,t)} · {m.field}</p>)}
      {a.targets.map((v,i)=><div key={i}>{v.label} · {v.id} {v.unbound&&t('有未绑定引文','Unbound reference')}
        {v.linked.map(id=><button key={id} className="link" onClick={()=>open(id)}>{id}</button>)}</div>)}
      {a.checkpoints.map(n=><div key={n.spanId}>{label(n.stage,t)} · <button className="link" onClick={()=>open(n.spanId)}>{n.spanId}</button></div>)}
    </details>
    <h2>{t('评测有没有发现问题','What the gates detected')}</h2>
    <div className={styles.compare}>
      {a.controls.map(g=><div key={g.layer}><b>{g.layer} · {g.layer==='L1'?t('规则','Rules'):t('模型裁判','Model judge')}</b>
        {diagnostic(g.layer)}
        <p>{t('上报结论','Reported')} · {label(g.verdict,t)}</p>
        {g.rows.map((v,i)=><p key={i}><button className="link" onClick={()=>open(v.spanId)}>{v.label}</button> · {label(v.reason,t)}</p>)}
        {!!g.invalid.length&&<button className="link" onClick={()=>open(g.invalid[0])}>{t('评分或引文存疑','Unverified rating or quote')} · {g.invalid.length}</button>}
      </div>)}
      <div><b>L3 · {t('重复试验','Repeated trials')}</b>
        {diagnostic('L3')}
        <p>{t('上报结论','Reported')} · {label(l3.reported,t)}</p>
        <p>{l3.planId?t('同轮独立试验','Independent trials'):t('本轮业务复算','Recomputed for this turn')} · {label(l3.reason||l3.status,t)} {l3.repeat&&l3.trials.length+'/'+l3.repeat}</p>
        <div className="actions">{l3.trials.map(v=><button key={v.traceId} className={styles.signal} onClick={()=>update({id:v.traceId,issue:null,group:null})}>#{v.trial} {label(v.result??v.business??'unknown',t)}</button>)}</div>
      </div>
    </div>
  </section>;
}
