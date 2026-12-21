import { useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { number, object, pretty, useLang } from '../lib/i18n';
import type { Trace } from '../lib/types';
import type { Tone } from './Shared';
import { Badge } from './Shared';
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
function list(value:unknown) { return Array.isArray(value)?value:[]; }
export function TraceQuality({trace}:{trace:Trace}) {
  const {t}=useLang(),[selected,show]=useState('');
  const metadata=object(trace.metadata);
  const gates=list(metadata.gates).map(object);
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
    const diagnostic=data.basis==='diagnostic_only'||(i===1&&!data.status&&scores.some(s=>s.source==='judge'));
    const count=checks.filter(check=>check.passed===true).length;
    const hint=runtime?t('有执行检查','Runtime checks'):i===0&&checks.length?count+' / '+checks.length+t(' 项',' checks'):
      i===1&&diagnostic&&status!=='diagnostic_only'?t('仅供诊断','Diagnostic'):
      i===2&&Number(data.missing)>0?t('缺 ','Missing ')+data.missing+t(' 次',' trials'):
      scores.length>1?scores.length+t(' 条评分',' scores'):null;
    return {layer,title,label,tone,data,checks,scores,hint,diagnostic,runtime};
  });
  const active=rows.find(row=>row.layer===selected);
  const additional=trace.scores.filter(s=>!/^L[123]$/i.test(s.name));
  return <section className={styles.quality} aria-label={t('三层评测','Evaluation layers')}>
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
      {active.checks.map((check,i)=><div className="row" key={i}>
        {check.passed===true?<Check size={14} className="positive"/>:check.passed===false?<X size={14} className="danger"/>:'—'}
        <span>{check.name==='file-exists'?t('产物存在','File exists'):check.name==='format'?t('格式检查','Format'):
          pretty(check.title??check.name??check.id)} {pretty(check.reason)}</span>
      </div>)}
      {active.diagnostic&&<p>{t('诊断结果未作为发布依据。','Diagnostic results do not authorize releases.')}</p>}
      {selected==='L2'&&metadata.judge!=null&&<p>{t('裁判','Judge')} · {pretty(metadata.judge)}</p>}
      {active.data.total!=null&&<p>{t('满分项','Full marks')} · {pretty(active.data.full)} / {pretty(active.data.total)}</p>}
      {list(active.data.disputed).length>0&&<p>{t('分歧','Disputed')} · {list(active.data.disputed).map(pretty).join(', ')}</p>}
      {active.data.trials!=null&&<p>{t('重复采样','Trials')} · {pretty(active.data.trials)}
        {active.data.successes!=null&&' · '+t('成功 ','Passed ')+pretty(active.data.successes)}
        {Number(active.data.missing)>0&&' · '+t('还需采样 ','Additional trials needed ')+pretty(active.data.missing)}</p>}
      {active.data.reason!=null&&<p>{pretty(active.data.reason)}</p>}
      {active.scores.map(s=><p key={s.id} className="quiet">{s.source} · {s.label??number(s.value,3)} {s.explanation}</p>)}
      {!active.scores.length&&!Object.keys(active.data).length&&
        <p>{t('这条链路没有该层的评测记录，运行成功也不会自动计为通过。','No evaluation at this layer. Execution success does not imply a pass.')}</p>}
    </div>}
    {additional.length>0&&<details className={styles.more}><summary>{t('其他评分','Other scores')} · {additional.length}</summary>
      {additional.map(s=><div key={s.id}><div className="row spread">
        <span>{s.name} <span className="tiny quiet">{s.source}</span></span><b>{s.label??number(s.value,3)}</b></div>
        {s.explanation&&<p>{s.explanation}</p>}</div>)}
    </details>}
  </section>;
}
