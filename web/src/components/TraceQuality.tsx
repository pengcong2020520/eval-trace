import { useState } from 'react';
import { api, message } from '../lib/api';
import { Check, ChevronDown, X } from 'lucide-react';
import { number, object, pretty, useLang } from '../lib/i18n';
import type { Trace, Receipt } from '../lib/types';
import type { Tone } from './Shared';
import { Badge } from './Shared';
import { href } from '../lib/router';
import styles from './TraceQuality.module.css';

function state(value:string,t:(a:string,b:string)=>string):[Tone,string] {
  switch(value) {
    case 'passed':case 'pass':return ['good',t('通过','Passed')];
    case 'failed':case 'fail':case 'blocked':return ['bad',t('未通过','Failed')];
    case 'review':case 'disputed':return ['warn',t('待复核','Review')];
    case 'unknown':case 'insufficient':return ['warn',t('证据不足','Insufficient')];
    case 'skipped':return ['neutral',t('未执行','Skipped')];
    case 'diagnostic_only':return ['info',t('仅供诊断','Diagnostic')];
    default:return ['neutral',value||t('未评测','Unscored')];
  }
}
const reasons:Record<string,[string,string]>={
  rules_checked:['执行与送达检查通过。答复是否正确需另评。','Execution and delivery checks passed. Answer quality is separate.'],
  rule_failure:['有执行、送达或断言检查未通过。','An execution, delivery or assertion check failed.'],
  unverified_delivery:['无法核实最终送达的答复。','The final delivery could not be verified.'],
  missing_judge:['缺少与本次答复绑定的裁判评分。','No judge score bound to this answer.'],
  unbound_rating:['裁判有打分记录，缺少可核实的达标线。','Ratings recorded without a verifiable threshold.'],
  invalid_rating:['裁判分数或引用原文无法核对。','Unverified judge rating or quote.'],
  judge_scored:['裁判已评分，可核对评分依据。','A judge score is available for inspection.'],
  not_scheduled:['没有同版重复试验计划，多轮对话不计为重复试验。','No repeat plan. Conversation turns do not count as trials.'],
  single_trial:['只有一次试验，无法评估稳定性。','A single trial cannot establish stability.'],
  partial_panel:['尚未收齐计划中的重复试验。','Some planned trials are missing.'],
  mixed_conditions:['输入、版本或评测条件不一致。','Input, build or evaluation conditions differ.'],
  incomplete_session:['会话不完整或样本不符合条件。','An incomplete or ineligible session was found.'],
  missing_receipt:['缺少独立执行回执。','Missing execution receipt.'],
  duplicate_receipt:['重复使用了同一次执行的回执。','Execution receipt reused.'],
  missing_local_judge:['部分试验缺少同一配置的本机评分。','A trial lacks a matching local ballot.'],
  no_verdict:['部分试验缺少一致判定。','Some trials lack a consistent verdict.'],
  duplicate_claim:['同层收到多份上报，需核对。','Multiple claims for the same layer.'],
  disagreement:['评分与上报结果或不同裁判之间存在分歧。','Conflicting verdicts.'],
  unstable:['多次试验结果不一致。','Trial outcomes differ.'],
  all_passed:['全部试验通过。','All trials passed.'],all_failed:['全部试验未通过。','All trials failed.'],
};
function SessionGrade({receipt:r}:{receipt:Receipt}) {
  const {t}=useLang();
  return <details className={styles.more} data-testid="session-grade">
    <summary>{t('外部会话评分','External session grade')} · {r.turns} {t('轮','turns')} · {state(r.status,t)[1]}</summary>
    <div className={styles.expanded}>
      <strong>{t('整段对话只计一次，独立于本轮门禁。','Counted once for the conversation, separately from request gates.')}</strong>
      {r.checks.map(c=><div className="row spread" key={c.id}><span>{c.id}</span>
        {c.applicable===false?<span className="quiet">{t('不适用','Not applicable')}</span>:
          <span>{c.score} / {r.max}　{t('达标线','Threshold')} {c.threshold}　{state(c.passed?'passed':'failed',t)[1]}</span>}</div>)}
      <div className="quiet">{r.evaluator} · {r.rubric}<br/>{t('关键请求','Focus request')} · {r.focusTraceId}</div>
    </div>
  </details>;
}
function list(value:unknown) { return Array.isArray(value)?value:[]; }
export function TraceQuality({trace}:{trace:Trace}) {
  const {t}=useLang(),[selected,show]=useState('');
  const metadata=object(trace.metadata);
  const [fresh,update]=useState<Trace>(),[busy,pending]=useState(false),[error,fail]=useState('');
  const changed=fresh?.traceId===trace.traceId&&fresh?.evaluation?.evidenceHash===trace.evaluation?.evidenceHash;
  const projection=changed&&!trace.evaluation?.gates[1]?.receipt?fresh.evaluation:trace.evaluation;
  async function judge() {
    pending(true);fail('');
    try {
      const path='/api/v1/traces/'+encodeURIComponent(trace.traceId);
      await api(path+'/judge',{body:{evidenceHash:trace.evaluation?.evidenceHash}});
      update(await api<Trace>(path));
    }catch(e){fail(message(e,t))}finally{pending(false)}
  }
  const producer=list(metadata.gates).map(object);
  const gates=projection?.gates??producer;
  const titles=[t('规则检查','Rules'),t('模型裁判','Model judge'),t('稳定性','Stability')];
  const rows=titles.map((title,i)=>{
    const layer='L'+(i+1),data=gates.find(g=>g.layer===layer)??{};
    const scores=trace.scores.filter(s=>s.name.toUpperCase()===layer);
    const runtime=i===0&&trace.source==='runtime'&&!data.checks&&list(metadata.checks).length>0;
    const checks=list(runtime?metadata.checks:data.checks).map(object);
    const votes=scores.map(s=>{
      if(s.source==='judge'&&s.label) {
        if(['fp','fn'].includes(s.label))return 'disputed';
        if(['tp','tn'].includes(s.label))return s.label==='tp'?'pass':'fail';
      }
      return s.label??(s.value===1?'pass':s.value===0?'fail':'');
    }).filter(Boolean);
    const status=pretty(data.status) || (votes.length?new Set(votes).size>1?'review':votes[0]:'');
    const [tone,label]=state(status,t);
    const diagnostic=!!projection||data.basis==='diagnostic_only'||(i===1&&!data.status&&scores.some(s=>s.source==='judge'));
    const count=checks.filter(check=>check.passed===true).length;
    const hint=projection&&data.reason==='missing_judge'?t('缺裁判票','No vote'):
      projection&&data.reason==='not_scheduled'?t('无试验计划','No plan'):
      projection&&data.reason==='unverified_delivery'?t('送达未核实','Unverified'):
      runtime?t('有执行检查','Runtime checks'):i===0&&checks.length?count+' / '+checks.length+t(' 项',' checks'):
      i===1&&diagnostic&&status!=='diagnostic_only'?t('仅供诊断','Diagnostic'):
      i===2&&Number(data.missing)>0?t('缺 ','Missing ')+data.missing+t(' 次',' trials'):
      scores.length>1?scores.length+t(' 条评分',' scores'):null;
    return {layer,title,label,tone,data,checks,scores,hint,diagnostic,runtime};
  });
  const active=rows.find(row=>row.layer===selected);
  const reason=reasons[pretty(active?.data.reason)];
  const receipt=object(active?.data.receipt);
  const capture=object(receipt.capture);
  const additional=trace.scores.filter(s=>!/^L[123]$/i.test(s.name));
  return <section className={styles.quality} aria-label={t('三层评测','Evaluation layers')}>
    {projection&&<div className={'row spread '+styles.summary}>
      <strong>{t('本轮评测','Request evaluation')}</strong>
      <span>{projection.gates.filter(g=>g.measured).length} / 3 {t('层有实测结论 · 仅供诊断','measured · diagnostic only')}</span>
    </div>}
    <div className={styles.gates}>{rows.map(({layer,title,tone,label,hint})=>
      <button key={layer} className={styles.gate} aria-expanded={selected===layer}
        onClick={()=>show(selected===layer?'':layer)}>
        <span className={styles.layer}>{layer} {title}<ChevronDown size={13}/></span>
        <span className="row wrap"><Badge tone={tone} dot>{label}</Badge>{hint&&<span className="tiny quiet">{hint}</span>}</span>
      </button>)}</div>
    {active&&<div className={styles.expanded}>
      <div className="row spread"><strong>{active.layer} · {active.title}</strong>
        <Badge tone={active.tone}>{active.label}</Badge></div>
      {active.runtime&&<p>{t('以下检查只验证产物是否生成和格式是否符合要求。','These runtime checks cover file creation and format only.')}</p>}
      {active.checks.filter(check=>!check.segment).map((check,i)=><div className="row" key={i}>
        {check.passed===true?<Check size={14} className="positive"/>:check.passed===false?<X size={14} className="danger"/>:'—'}
        <span>{check.name==='file-exists'?t('产物存在','File exists'):check.name==='format'?t('格式检查','Format'):
          projection&&!check.title&&check.id==='execution'?t('执行过程无错误','No execution errors'):
          projection&&!check.title&&check.id==='delivery'?t('送达内容与最终输出一致','Delivery matches output'):
          pretty(check.title??check.name??check.id)} {pretty(check.reason)}
          {projection&&check.spanId!=null&&<span className="quiet"> · {pretty(check.spanId)}</span>}</span>
      </div>)}
      {active.diagnostic&&<p>{t('诊断结果未作为发布依据。','Diagnostic results do not authorize releases.')}</p>}
      {selected==='L2'&&metadata.judge!=null&&<p>{t('裁判','Judge')} · {pretty(metadata.judge)}</p>}
      {active.data.total!=null&&<p>{t('满分项','Full marks')} · {pretty(active.data.full)} / {pretty(active.data.total)}</p>}
      {list(active.data.disputed).length>0&&<p>{t('分歧','Disputed')} · {list(active.data.disputed).map(pretty).join(', ')}</p>}
      {active.data.trials!=null&&<p>{t('重复采样','Trials')} · {pretty(active.data.trials)}
        {active.data.successes!=null&&' · '+t('成功 ','Passed ')+pretty(active.data.successes)}
        {Number(active.data.missing)>0&&' · '+t('还需采样 ','Additional trials needed ')+pretty(active.data.missing)}</p>}
      {active.data.reason!=null&&<p>{projection&&reason?t(...reason):pretty(active.data.reason)}</p>}
      {projection&&active.data.observed!=null&&<p>{t('复算结论','Observed verdict')} · {state(pretty(active.data.observed),t)[1]}</p>}
      {trace.localJudge&&selected==='L2'&&active.data.reason==='missing_judge'&&<div>
        <button type="button" disabled={busy} onClick={judge} className="button">
          {busy?t('本机评分中…','Scoring locally…'):t('用本机模型评测本轮','Judge this reply locally')}</button>
        {error&&<p role="alert">{error}</p>}
      </div>}
      {projection&&capture.type==='local-model'&&<section data-testid="local-ballot" className={styles.ballot}>
        <strong>{t('本机裁判','Local judge')} · {pretty(receipt.model)} · {pretty(receipt.rubric)}</strong>
        {active.checks.filter(c=>c.segment!=null).map((c,i)=><div key={i}>
          <div className="row spread wrap"><strong>{pretty(c.id)}　{pretty(c.score)} / {pretty(receipt.max)}</strong>
            <span>{t('达标线 ','Minimum ')}{pretty(c.threshold)}　<Badge tone={c.passed?'good':'bad'}>
              {c.passed?t('通过','Pass'):t('未通过','Fail')}</Badge></span></div>
          <p>{pretty(c.comment)}</p><q>{pretty(c.quote)}</q>
        </div>)}
        <details><summary>{t('查看裁判回执与评分标准','Receipt and criteria')}</summary>
          <p>{t('送达步骤','Delivered at')} · {pretty(receipt.spanId)}　{t('回执','Receipt')} · {pretty(receipt.receiptId)}</p>
          <p>{t('模型版本','Model digest')} · {pretty(capture.revision)}</p>
          <p>{t('评测配置','Profile digest')} · {pretty(capture.digest)}</p>
          <p>{pretty(capture.createdAt)} · {pretty(capture.elapsedMs)} ms · {pretty(capture.inputTokens)} / {pretty(capture.outputTokens)} tokens</p>
          {active.checks.filter(c=>c.criterion).map((c,i)=><p key={i}>{pretty(c.id)} · {pretty(c.criterion)}</p>)}
        </details>
      </section>}
      {projection&&capture.type!=='local-model'&&receipt.quote!=null&&<p>{pretty(receipt.evaluator)} · {pretty(receipt.model)} · {pretty(receipt.rubric)} · “{pretty(receipt.quote)}”</p>}
      {projection&&(active.data.planId?<section className={styles.ballot} data-testid="local-trials">
        <strong>{t('同一轮问题，每次单独会话','Same turn, independent sessions')}</strong>
        <p>{t('每次都要有独立回执，且 L1、L2 都通过，稳定性才通过。',
          'Every trial needs distinct receipts and a pass at both L1 and L2.')}</p>
        {list(active.data.samples).map(s=><div key={s.traceId}>
          <div className="row spread wrap">
            <strong>#{s.trial}　<Badge tone={state(s.result,t)[0]}>{state(s.result,t)[1]}</Badge></strong>
            <span>L1 {state(s.l1,t)[1]}　 L2 {state(s.l2,t)[1]}</span>
            <a className="link" href={href('traces',{trace:s.traceId,wide:1})}>
              {s.traceId===trace.traceId?t('当前请求','Current request'):t('查看回答','View answer')}</a>
          </div>
          {s.reason&&reasons[s.reason]&&<p>{t(...reasons[s.reason])}</p>}
          <details><summary>{t('会话与回执','Session and receipts')} · {t('随机种子','Seed')} {s.seed}</summary>
            <p>{t('会话','Session')} · {s.sessionId}</p><p>Trace · {s.traceId}</p>
            <p>{t('生成','Generation')} · {pretty(s.generationReceipt)||'—'}</p>
            <p>{t('裁判','Judge')} · {pretty(s.judgeReceipt)||'—'}</p>
            <p>{t('试验计划','Trial plan')} · {pretty(active.data.planId)}</p>
          </details>
        </div>)}
      </section>:list(active.data.samples).map(s=><p key={s.traceId}>
        #{s.trial} · {state(s.business,t)[1]} · {s.traceId}</p>))}
      {projection&&producer.filter(g=>g.layer===selected).map((g,i)=><p className="quiet" key={i}>
        {t('原始上报','Producer claim')} · {state(pretty(g.status),t)[1]}
        {list(g.checks).map((c,j)=><span key={j}> · {pretty(c?.title??c?.name??c?.id)}</span>)}</p>)}
      {active.scores.map(s=><p key={s.id} className="quiet">{s.source} · {s.label??number(s.value,3)} {s.explanation}</p>)}
      {!active.scores.length&&!Object.keys(active.data).length&&
        <p>{t('这条链路没有该层的评测记录，运行成功也不会自动计为通过。','No evaluation at this layer. Execution success does not imply a pass.')}</p>}
    </div>}
    {projection?.session&&<SessionGrade receipt={projection.session}/>}
    {additional.length>0&&<details className={styles.more}><summary>{t('其他评分','Other scores')} · {additional.length}</summary>
      {additional.map(s=><div key={s.id}><div className="row spread">
        <span>{s.name} <span className="tiny quiet">{s.source}</span></span><b>{s.label??number(s.value,3)}</b></div>
        {s.explanation&&<p>{s.explanation}</p>}</div>)}
    </details>}
  </section>;
}
