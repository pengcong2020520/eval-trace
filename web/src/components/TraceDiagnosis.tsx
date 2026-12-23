import { useState } from 'react';
import { ArrowRight, Play } from 'lucide-react';
import { api, message } from '../lib/api';
import type { Trace, Span } from '../lib/types';
import type { Analysis, Contrast, ReplayPlan, ReplayResult } from '../lib/diagnosis';
import { label } from '../lib/diagnosis';
import { object, pretty, useLang } from '../lib/i18n';
import { href } from '../lib/router';
import { Badge, CopyButton } from './Shared';
import styles from './TraceDiagnosis.module.css';

type Select = (id:string)=>void;
function stringify(x:unknown) { return typeof x==='string'?x:''; }
function rows(x:unknown) { return Array.isArray(x)?x.map(object):[]; }
function Outcome({value}:{value:ReplayResult['before']}) {
  const {t}=useLang();
  return <div>{value.text ?? (value.ids ? value.ids.join(' · ')||t('未选中','None selected') :
    value.passed?t('命中','Matched'):t('未命中','No match'))}</div>;
}

function Replay({plan,trace,select}:{plan:ReplayPlan;trace:Trace;select:Select}) {
  const {t}=useLang();
  const [busy,run]=useState(false), [error,setError]=useState(''), [result,set]=useState<ReplayResult>();
  const [value,choose]=useState(plan.suggested);
  const span=trace.spans.find(s=>s.spanId===plan.spanId);
  const input=object(span?.input),field=plan.field;
  const title=label(plan.operator,t);
  if (!field||!span) return <p className="small quiet">{title} · {label(plan.reason||'insufficient',t)}</p>;
  const display=(v:string|number|undefined)=>field==='deduplicate'?label(String(v),t):v||t('无','None');
  async function replay() {
    run(true); setError(''); set(undefined);
    try {
      set(await api<ReplayResult>('/api/v1/traces/'+encodeURIComponent(trace.traceId)+'/replay',{
        body:{spanId:plan.spanId,etag:plan.etag,set:{[plan.field!]:value}},
      }));
    } catch (e) {setError(message(e,t));} finally {run(false);}
  }
  const terms=Array.isArray(input.terms)?input.terms.filter(v=>typeof v==='string'):[];
  return <section className={styles.replay} aria-label={title}>
    <div className="row wrap">
      <button className={styles.step} onClick={()=>select(span.spanId)}>{span.name}</button>
      <label className="row wrap">{title} <b>{display(plan.original)}</b> <ArrowRight size={13}/>
        {field==='limit'?<input aria-label={title} type="number" min={1} max={rows(input.items).length} value={value}
          onChange={e=>{choose(Number(e.target.value));set(undefined);}} disabled={busy}/>:
          field==='prefix'?<select value={value} aria-label={title} disabled={busy}
            onChange={e=>{choose(e.target.value);set(undefined);}}>
            {terms.map((v,i)=><option key={i}>{v}</option>)}</select>:<b>{display(value)}</b>}
      </label>
      <button className="button primary dense" disabled={busy||value===plan.original||field==='limit'&&
        (!Number.isInteger(value)||Number(value)<1||Number(value)>rows(input.items).length)}
        onClick={()=>void replay()}><Play size={12}/>{busy?t('正在复现','Running'):t('验证这一步','Run replay')}</button>
    </div>
    {error&&<p role="alert" className="danger">{error}</p>}
    {result&&<div role="status" className={styles.result}>
      <strong>{result.changed?t('节点输出有变化','Step output changed'):t('节点输出相同','Same step output')}</strong>
      {result.verifiedBaseline&&<span className="small quiet"> · {t('原结果已核验','Original matched')} · {t('外部调用','External calls')} {result.externalCalls}</span>}
      <div className={styles.pair}>
        <section><b>{t('原输出','Original')}</b><Outcome value={result.before}/></section>
        <section><b>{t('修改后','Modified')}</b><Outcome value={result.after}/></section>
      </div>
    </div>}
  </section>;
}

function PairedEvidence({pair,select,checks}:{pair:Contrast;select:Select;checks:Analysis['checks']}) {
  const {t}=useLang();
  const names=(ids:string[])=>ids.map(id=>checks.find(c=>c.id===id)?.label||id).join(' · ');
  return <details className={styles.block}>
    <summary>{t('生成节点配对复验','Paired generation study')} · {label(pair.outcome,t)}</summary>
    {pair.reason?<p className="small quiet">{label(pair.reason,t)}</p>:<>
      <p className="small quiet">{t('这是另行导入的模型调用。已核对原输入摘要和单个字段差异。复验没有重发消息，不改变原评分。','Imported model calls. The original input digest and a one-field difference match. No message was sent again and scores are unchanged.')}</p>
      <div className={styles.pair}>
        {[pair.before,pair.after].map((s,i)=>s&&<section key={i}>
          <div className="row wrap"><b>{i?t('变更组','Variant'):t('原条件','Control')}</b>
            <Badge tone={s.status==='passed'?'good':'warn'}>{label(s.status,t)}</Badge>
          </div>
          <p className="small quiet">{pair.field} · {i?pair.replacement:pair.original}</p>
          {s.status==='blocked'?<p>{t('拦截原因','Blocked by')} · {s.reason}</p>:<p>{s.text}</p>}
          {!!s.failed?.length&&<p className="small danger">{t('未通过','Missed')} · {names(s.failed)}</p>}
        </section>)}
      </div>
      <p className="tiny quiet">{t('仅比较这些指标','Checks in this comparison')} · {names(pair.criteria??[])}</p>
    </>}
    <button className={styles.step} onClick={()=>select(pair.spanId)}>{t('核对配对证据','Inspect paired evidence')}</button>
  </details>;
}

function Provenance({spans,select}:{spans:Span[];select:Select}) {
  const {t}=useLang();
  const last=(stage:string)=>spans.findLast(s=>s.attributes.stage===stage&&s.status!=='ERROR'&&!s.truncated);
  const writer=last('generate'),assembly=last('assemble'),profile=last('profile'),context=last('context');
  const facts=object(profile?.output).facts;
  const local=object(object(assembly?.output).local);
  const prefix=stringify(local.prefix),suffix=stringify(local.suffix),draft=stringify(object(writer?.output).text);
  const assembled=stringify(object(assembly?.output).text);
  const linked=!!writer&&!!assembly&&object(assembly.input).generationId===writer.spanId&&!!draft&&!!assembled;
  const split=linked&&prefix+draft+suffix===assembled;
  const guides=object(context?.output);
  const lines=Array.isArray(facts)?facts.map(x=>stringify(x)||stringify(object(x).text)).filter(Boolean):[];
  if (!lines.length&&!draft&&!assembled&&!guides.guidance) return null;
  return <details className={styles.block}>
    <summary>{t('答复从哪里来','Where the reply came from')}
      {split&&(prefix||suffix)?' · '+t('含本地拼接','Includes local additions'):''}</summary>
    {lines.length>0&&profile&&<div className={styles.layer}>
      <button className={styles.step} onClick={()=>select(profile.spanId)}>{t('画像中的事实','Profile facts')}</button>
      <p>{lines.join(' · ')}</p>
    </div>}
    {context&&stringify(guides.guidance)&&<div className={styles.layer}>
      <button className={styles.step} onClick={()=>select(context.spanId)}>{t('给模型的本轮要求','Guidance for this turn')}</button>
      <p>{stringify(guides.guidance)}</p>
    </div>}
    {draft&&writer&&<div className={styles.layer}>
      <button className={styles.step} onClick={()=>select(writer.spanId)}>{t('模型生成的正文','Generated text')}</button>
      <p>{draft}</p>
    </div>}
    {split&&(prefix||suffix)&&<div className={styles.layer}>
      <button className={styles.step} onClick={()=>select(assembly.spanId)}>{t('本地组装','Local assembly')}</button>
      {prefix&&<p><b>{t('文首添加','Prefix')}</b> · {prefix.trim()}</p>}
      {suffix&&<p><b>{t('文末添加','Suffix')}</b> · {suffix.trim()}</p>}
    </div>}
    {!split&&assembled&&assembly&&<div className={styles.layer}>
      <button className={styles.step} onClick={()=>select(assembly.spanId)}>{t('组装结果','Assembled text')}</button>
      <p>{assembled}</p>
    </div>}
  </details>;
}

function BlindReviews({spans,select}:{spans:Span[];select:Select}) {
  const {t}=useLang();
  const receipt=spans.findLast(s=>s.attributes.stage==='delivery');
  const sent=object(receipt?.output);
  const items=spans.filter(s=>s.attributes.stage==='judge'&&s.attributes.operator==='blind_review');
  if(!items.length)return null;
  return <section className={styles.block} aria-label={t('盲评依据','Blind review evidence')}>
    <b>{t('盲评依据','Blind review evidence')}</b>
    <p className="small quiet">{t('整场评分，以下引文出自这一轮。0 未达到，1 部分达到，2 达到。','Session grades with quotes from this turn. 0 missed, 1 partial, 2 met.')}</p>
    {items.map(s=>{
      const result=object(s.output),quote=stringify(result.quote),why=stringify(result.why);
      const scores=rows(result.ratings);
      const matched=sent.status==='sent'&&quote.trim().length>=5&&stringify(sent.text).includes(quote)&&
        !quote.includes('[REDACTED]')&&s.status!=='ERROR'&&why.trim()&&scores.length===5&&
        new Set(scores.map(r=>stringify(r.label))).size===5&&
        scores.every(r=>stringify(r.label)&&typeof r.score==='number'&&[0,1,2].includes(r.score));
      return <div key={s.spanId} className={styles.layer}>
        <button className={styles.step} onClick={()=>select(s.spanId)}>{s.name}</button>
        {matched?<><p>“{quote}”</p>
          <div className="row wrap">{scores.map((r,i)=><Badge key={i} tone={r.score===2?'good':r.score===0?'bad':'neutral'}>
            {stringify(r.label)} {Number(r.score)}
          </Badge>)}</div>
          <p>{why}</p></>:<p className="danger">{t('引文或评分无法核实','Unverified quote or scores')}</p>}
      </div>;
    })}
  </section>;
}

function Knowledge({span,select}:{span:Span;select:Select}) {
  const {t}=useLang();
  const out=object(span.output),decisions=rows(out.decisions);
  return <details className={styles.block}>
    <summary>{t('知识筛选','Knowledge selection')} · {t('候选','Candidates')} {decisions.length} · {t('选入','Selected')} {Array.isArray(out.ids)?out.ids.length:'—'}</summary>
    <p className="tiny quiet">{t('名次为筛选前的排序。选入、模型引用和最终送达是不同步骤。','Ranks precede filtering. Selection, citation and delivery are distinct steps.')}</p>
    {decisions.map((r,i)=><div key={i} className={styles.candidate}>
      <b>#{pretty(r.rank)}</b><span>{pretty(r.id)}{r.target?' → '+pretty(r.target):''}</span>
      <span>{t('得分','Score')} {pretty(r.score)}</span>
      <span>{label(stringify(r.reason),t)} {r.cited===true?' · '+t('已引用','Cited'):''}</span>
    </div>)}
    <button className="link" onClick={()=>select(span.spanId)}>{t('查看筛选输入与输出','Selection inputs and outputs')} <ArrowRight size={13}/></button>
  </details>;
}

function Divergence({item,trace,select}:{item:Analysis['findings'][number];trace:Trace;select:Select}) {
  const {t}=useLang();
  const node=trace.spans.find(s=>s.spanId===item.spanId);
  const rule=trace.analysis!.checks.find(c=>c.id===item.checkId);
  const detail=object(node?.output);
  const focus=item.code==='context_priority'?stringify(detail.guidance):
    item.code==='execution_error'?node?.errorCode||trace.errorCode:
    item.code==='policy_blocked'?stringify(detail.rule):'';
  const explain=item.kind==='signal'?t('检索结果的变化不能单独解释答错。','Retrieval evidence alone cannot explain a wrong answer.'):
    item.kind==='control'?t('只验证规则是否依赖字面用词，需单独复核答复质量。','This tests literal matching only. Review answer quality separately.'):
    item.level==='hypothesis'?t('未隔离提示、模型和其他上下文的影响。','Prompt, model and context effects have not been isolated.'):
    item.code==='policy_blocked'?t('拦截是可见的结果。没有原草稿时，不能断定拦截是否正确。','The block is visible. Without the original draft its correctness is unknown.'):
    item.code==='execution_error'?t('已记录失败位置，上游原因仍需核查。','The failure is visible. Its upstream cause needs investigation.'):'';
  return <article className={styles.finding} data-kind={item.kind}>
    <div className="row wrap"><Badge tone={item.level==='reproduced'?'teal':item.level==='observed'?'info':'warn'}>
      {label(item.level,t)}</Badge><strong>{label(item.code,t)}</strong></div>
    {rule&&<div>{rule.label}{rule.rule&&!rule.label.includes(rule.rule.value)&&<> · <b>“{rule.rule.value}”</b></>}</div>}
    {node&&<div className={styles.at}><span>{t('定位','Location')}</span>
      <button className={styles.step} onClick={()=>select(node.spanId)}>{node.name}</button>
      {focus&&<span>{focus}</span>}</div>}
    {explain&&<p className="small quiet">{explain}</p>}
    {item.gaps.length>0&&<p>{t('这项问题仍通过了','Passed despite this issue')} {item.gaps.map(k=>label(k,t)).join(' · ')}</p>}
    {!!item.refs.length&&<div className={styles.path} aria-label={t('证据链','Evidence path')}>
      {item.refs.map(id=>{
        const step=trace.spans.find(s=>s.spanId===id);
        return step&&<button key={id} onClick={()=>select(id)} title={id} aria-current={id===item.spanId?'step':undefined}>
          {step.name}</button>;
      })}
    </div>}
  </article>;
}

export default function TraceDiagnosis({trace,select}:{trace:Trace;select:Select}) {
  const {t}=useLang(), {analysis:a,related}=trace;
  const meta=object(trace.metadata.requestTrace);
  const relatedRows=related?[...related.session,...related.task]:[];
  const taskId=stringify(meta.businessTaskId);
  const technical=[['Session',trace.sessionId],['Trace',trace.traceId],['Task',taskId]];
  const spans=trace.spans.filter(s=>s.parentSpanId).sort((a,b)=>Number(a.attributes.sequence)-Number(b.attributes.sequence));
  const decisions=spans.filter(s=>s.attributes.stage==='select'&&Array.isArray(object(s.output).decisions));
  const annotations=spans.filter(s=>s.attributes.stage==='annotation'&&stringify(object(s.output).verdict));
  const plans=a?.plans.filter(p=>!p.reason)??[];
  const reasons=a?.plans.filter(p=>p.reason)??[];
  const replays=new Set(a?.findings.map(f=>f.replayId).filter(Boolean));
  const optIn=!!meta.version;
  if (!optIn&&!a?.findings.length&&relatedRows.length<2) return null;
  return <section className={styles.panel} aria-label={t('根因分析','Root cause analysis')}>
    {a&&(optIn||!!a.findings.length)&&<>
      <div className="row spread wrap">
        <h3>{t('根因分析','Root cause analysis')}</h3>
        <div className="row wrap">
          <Badge tone={a.business==='failed'?'bad':a.business==='passed'?'good':'neutral'}>
            {a.business==='unknown'&&!a.checks.length?t('本步无业务评分','No score on this step'):t('业务','Answer')+' · '+label(a.business,t)}</Badge>
          {optIn&&<Badge>{label(a.impact,t)}</Badge>}
        </div>
      </div>
      <BlindReviews spans={spans} select={select}/>
      {annotations.map(s=>{const mark=object(s.output);return <div key={s.spanId} className={styles.finding}>
        <div className="row wrap"><Badge tone="purple">{t('随链路导入的人工意见','Imported review note')}</Badge>
          <strong>{stringify(mark.dimension)} · {stringify(mark.verdict)}</strong></div>
        <div>{stringify(mark.comment)}</div>
        <button className={styles.step} onClick={()=>select(s.spanId)}>{t('查看标注来源，不改变原评分','See annotation source · scores unchanged')}</button>
      </div>;})}
      {a.incomplete&&<p className="small danger">{t('部分证据缺失或截断，不能确认完整链路。','Some evidence is missing or clipped.')}</p>}
      {a.findings.map((item,i)=><Divergence key={i} item={item} trace={trace} select={select}/>)}
      {!a.findings.length&&<p className="small quiet">{t('当前证据中未发现可定位的问题。','No issue could be located in the available evidence.')}</p>}
      {!!a.checks.length&&<details className={styles.block}>
        <summary>{t('本次请求的业务检查','Request checks')} · {a.checks.filter(c=>c.passed).length} / {a.checks.length}</summary>
        {a.checks.map((c,i)=><button className={styles.check} key={i} onClick={()=>select(c.spanId)}>
          <Badge tone={c.passed===true?'good':c.passed===false?'bad':'warn'}>
            {label(c.passed===true?'passed':c.passed===false?'failed':'unknown',t)}</Badge>
          <span>{c.label}{c.rule?' · “'+c.rule.value+'”':''}</span></button>)}
      </details>}
      {a.contrasts?.map(pair=><PairedEvidence key={pair.spanId} pair={pair} checks={a.checks} select={select}/>)}
      {optIn&&<Provenance spans={spans} select={select}/>}
      {decisions.map(s=><Knowledge span={s} select={select} key={s.spanId}/>)}
      {a.plans.length>0&&<details className={styles.block} open={replays.size>0}>
        <summary>{t('单变量回放','Single-variable replay')} · {plans.length} {t('项可验证','available')}</summary>
        <p className="small quiet">{t('固定这一步的输入，只改一个参数。不会调用模型、重新发送，或改写原评测。','Changes one parameter on recorded input. No model calls, sends or changes to scores.')}</p>
        {[...plans.filter(p=>replays.has(p.spanId)),...plans.filter(p=>!replays.has(p.spanId)),...reasons].map(p=>
          <Replay key={p.spanId} plan={p} trace={trace} select={select}/>)}
      </details>}
    </>}
    {relatedRows.length>1&&<div className={styles.links}>
      <span>{t('同一会话','Session')}</span>
      {relatedRows.map(r=><a key={r.traceId} href={href('traces',{trace:r.traceId,wide:1})}
        title={r.traceId} aria-current={trace.traceId===r.traceId?'step':undefined}>
        {r.sessionId===trace.sessionId?'#'+r.position:t('关联任务','Linked task')} {r.trigger?label(r.trigger,t):r.name}
      </a>)}
      {related?.partial&&<span>{t('仅展示前 500 条','First 500 only')}</span>}
    </div>}
    <details className={styles.block}>
      <summary>{t('会话、任务与节点 ID','Session, task and span IDs')}</summary>
      {technical.map(([k,v])=>v&&<div className={styles.id} key={k}><span>{k}</span><code>{v}</code><CopyButton value={v}/></div>)}
      {spans.map(s=><div className={styles.id} key={s.spanId}>
        <button className={styles.step} onClick={()=>select(s.spanId)}>{s.name}</button>
        <code>{s.spanId}</code><CopyButton value={s.spanId}/></div>)}
    </details>
  </section>;
}
