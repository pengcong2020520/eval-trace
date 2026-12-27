import {useState} from 'react';
import {api,message} from '../lib/api';
import {useToast} from '../lib/context';
import {useAbortableFetch} from '../lib/hooks';
import {useLang,type Translate} from '../lib/i18n';
import {go,useQueryState} from '../lib/router';
import {name,type Case} from '../lib/badcases';
import {Badge,Problem} from './Shared';
import styles from './BadCases.module.css';

type Score={passed:number;failed:number;unknown:number;total:number};
type Member={traceId:string;role:string;caseId?:string;trial?:number;before:boolean|null;after:boolean|null;
  controlState?:string;variant?:string;reason?:string;concerns?:string[];regressions?:string[];fixed?:string[]};
export type Trial={id:string;status:string;patch:{operator:string;field:string;spanId:string;from:string|number;to:string|number};
  preference?:string;controlAudit:{total:number;unchanged:number;unverified:number;duplicate:number;exposed:number};
  blockers:string[];before:Score;after:Score;controls:number;omitted:number;fixed:number;regressed:number;rows:Member[]};
type Batch={available:boolean;approved:boolean;stale:boolean;binding:string;history:number;trials?:Trial[];
  request?:{reason:string;stage?:string;spanId?:string};automatic:boolean};

const messages:Record<string,[string,string]>={
  ready_for_review:['可送审','Ready for decision'],preview:['待双人确认','Provisional'],
  regressed:['已拦截新失败','Regression caught'],blocked:['证据不足或未修复','Blocked'],
  no_transform:['缺少可验证的变更节点，需补充处理步骤和输入输出。','Supply a reproducible transform and its inputs and outputs.'],
  no_rule:['缺少可执行断言。请在盲审中标注错误、预期和修正。','A reviewer must supply a testable expectation and correction.'],
  needs_review:['还有待确认的异常','Unconfirmed failures'],unsettled_review:['评审未结束','Review unfinished'],
  independent_review_needed:['裁判与生成模型重叠，等待独立盲评','Judge overlaps with writer. Independent review needed'],
  semantic_unresolved:['语义复评尚未通过','Semantic review unresolved'],
  preference_unresolved:['盲评暂未支持候选答复','Blind review has not favored the variant'],
  variant:['两人均倾向候选答复','Both preferred the variant'],delivered:['两人均倾向原答复','Both preferred the original'],
  tie:['两人均认为相当','Both voted tie'],split:['两人评审结论不同','Reviewers disagree'],pending:['等待双人盲评确认','Awaiting two independent reviews'],
  duplicate:['重复输入','Duplicate input'],exposed:['答复发生变化','Changed reply'],unchanged:['答复未变','Unchanged reply'],
  unverified:['证据不足或检查不可比','Insufficient or incompatible evidence'],
  needs_control:['缺少独立正常对照','Missing independent control'],regression:['新增失败','New failure'],
  not_fixed:['未复现失败变通过','Red to green not proven'],different_answer:['与人工修正不同，仍需独立复评','Variant differs from the reviewed correction'],
  remaining_failures:['同类样本仍有失败','Remaining failures'],different_transform:['步骤或参数不一致','Transform differs'],
  ineligible:['数据不完整或仅供诊断','Incomplete or ineligible case'],recheck_required:['仍需复核风险','Check outstanding risks'],
  ambiguous_checks:['指标编号冲突','Duplicate check IDs'],incomplete_checks:['有无法复算的检查','Some checks could not run'],
  batch_limit:['超出单批容量，未运行项计入未定','Batch limit reached. Omitted rows stay unknown.'],
  missing_link:['调用关系缺失','Missing link'],model_required:['必须重新生成','Generation required'],
  opaque_context:['上下文步骤不可重放','Unknown context transform'],opaque_assembly:['组装步骤不可重放','Unknown assembly transform'],
  ambiguous_wrapper:['无法确认替换位置','Replacement site ambiguous'],empty_result:['无有效输出','No valid output'],
  source:['原失败样本','Source'],control:['正常对照','Control'],repeat:['同例重复','Repeat'],peer:['其他同类','Peer']
};
const label=(k:string,t:Translate)=>Object.hasOwn(messages,k)?t(...messages[k]):name(k,t);

function Comparison({trial:r,trace:c,request,busy}:{trial:Trial;trace:Case;request:()=>void;busy:boolean}){
  const {t}=useLang(),{update}=useQueryState();
  const patch=r.patch;
  const show=(b:boolean|null)=>b===null?t('未定','Unknown'):b?t('通过','Pass'):t('失败','Fail');
  const score=(s:Score)=>s.passed+' / '+s.total+' · '+s.failed+t(' 失败',' failed')+' · '+s.unknown+t(' 未定',' unknown');
  return <div className={styles.fix}>
    <div className="actions">
      <Badge tone={r.status==='regressed'?'bad':r.status==='ready_for_review'?'info':'warn'}>{label(r.status,t)}</Badge>
      <button className="link" onClick={()=>go('traces',{trace:c.traceId,span:patch.spanId})}>
        {patch.field==='limit'&&patch.operator==='select'?t('选择上限','Selection limit'):name(patch.operator,t)}　{name(String(patch.from),t)} → {name(String(patch.to),t)}</button>
    </div>
    <div className={styles.compare}><div><b>{t('原规则通过数','Before · rule passes')}</b><p>{score(r.before)}</p></div>
      <div><b>{t('实验规则通过数','After · rule passes')}</b><p>{score(r.after)}</p></div></div>
    <span>{t('有效正常对照','Eligible controls')} {r.controls}　{t('失败转通过','Fixed locally')} {r.fixed}　{t('出现新增失败','Regressions')} {r.regressed}</span>
    <small>{t('同组正常记录','Normal records')} {r.controlAudit.total} · {label('unchanged',t)} {r.controlAudit.unchanged} · {label('duplicate',t)} {r.controlAudit.duplicate} · {label('unverified',t)} {r.controlAudit.unverified}</small>
    {r.preference==='available'?<div><button className="button" disabled={busy} onClick={request}>
      {t('发起候选答复双人盲评','Request blind comparison')}</button></div>:
      r.preference&&<p role="status">{label(r.preference,t)} · {t('只比较答复，仍须通过回归与发布检查。','Preference only. Regression and release checks still apply.')}</p>}
    {!!r.blockers.length&&<span>{r.blockers.map(k=>label(k,t)).join(' · ')}</span>}
    <details><summary>{t('核对答复与每条结果','Compare answers and inspect rows')}</summary>
      {r.rows[0]?.variant&&<div className={styles.compare}>
        <div><b>{t('实际发送','Delivered')}</b><p>{c.output}</p></div>
        <div><b>{t('候选答复 · 未发送','Proposed reply · unsent')}</b><p>{r.rows[0].variant}</p></div></div>}
      {r.rows.map(m=><div key={m.traceId} className={styles.finding}>
        <div className="actions">
          <button className="link" onClick={()=>update({id:m.traceId,issue:null,group:null,offset:null})}>
            {label(m.role,t)} · {m.caseId||m.traceId} {m.trial&&'#'+m.trial}</button>
          <span>{show(m.before)} → {show(m.after)}</span>
        </div>
        {m.controlState&&<small>{label(m.controlState,t)}</small>}
        {m.reason&&<span>{label(m.reason,t)}</span>}
        {!!m.concerns?.length&&<small>{m.concerns.map(k=>label(k,t)).join(' · ')}</small>}
        {!!m.fixed?.length&&<small>{t('恢复','Recovered')} · {m.fixed.join(', ')}</small>}
        {!!m.regressions?.length&&<small>{t('新增失败','New failures')} · {m.regressions.join(', ')}</small>}
      </div>)}
      {!!r.omitted&&<p>{t('未运行','Omitted')} · {r.omitted}</p>}
      <small>{t('实验编号','Trial ID')} · {r.id}</small>
    </details>
  </div>;
}

export function RepairPanel({trace:c,refresh:reload}:{trace:Case;refresh:()=>void}){
  const {t}=useLang(),toast=useToast(),[busy,setBusy]=useState(false);
  const path='/api/v1/repairs/'+encodeURIComponent(c.traceId);
  const {data:b,error,retry}=useAbortableFetch<Batch>(c.active||c.report.business==='failed'?path:null);
  if(!error&&!b?.available&&!b?.request)return null;
  async function refresh(compare?:string){
    setBusy(true);
    try{await api(path,{body:{binding:b?.binding,compare}});reload();}
    catch(e){toast({text:message(e,t),error:true});}
    finally{retry();setBusy(false);}
  }
  return <section aria-label={t('候选修复实验','Candidate repair trials')}>
    <div className="flex row spread wrap"><h2>{t('这项改动会影响其他回答吗？','Does the change affect other replies?')}</h2>
      {b?.available&&<button className="button" disabled={busy} onClick={()=>void refresh()}>{t('按当前证据复测','Recheck current evidence')}</button>}</div>
    <Problem error={error} retry={retry}/>
    {b?.request&&<p>{label(b.request.reason,t)} {b.request.spanId&&<button className="link" onClick={()=>go('traces',{trace:c.traceId,span:b.request?.spanId})}>{t('查看证据节点','Open evidence step')}</button>}</p>}
    {b?.stale&&<p>{t('对照或评测依据已变化，请重新运行。','Controls or criteria changed. Recheck this batch.')}</p>}
    {!!b?.trials?.length&&<>
      <p>{b.approved?t('已关联双人确认的回归用例。','Linked to a double-reviewed regression.'):
        t('只作预检，未写入正式回归集。','Preview only. No approved case added.')}
        {t('同版本、同批次、同题型与渠道，按相同轮次的请求计算。未定项计入分母。','Same build, cohort, topic, channel and turn. Unknown requests stay in the denominator.')}</p>
      {b.trials.map(trial=><Comparison key={trial.id} trial={trial} trace={c} busy={busy} request={()=>void refresh(trial.id)}/>)}
      <small>{b.automatic?t('自动调度','Automatically scheduled'):t('手动复测','Manual retest')} · {t('只统计离线规则。未调用模型或改变上线配置。','Offline rules only. No model call or rollout change.')}</small>
    </>}
  </section>;
}
