import {useState} from 'react';
import {api,message} from '../lib/api';
import {useToast} from '../lib/context';
import {useLang} from '../lib/i18n';
import styles from './BadCases.module.css';

type Rating={name:string;blocking:boolean;scores:number[]};
type Panel={rows:Rating[];evidence:{quote:string}[]};
type Check={status:string;fixed:string[];failed:string[];loss:string[]};
export type Recheck={
  id:string;kind:string;status:string;before:Panel;after:Panel;preference?:string;
  text?:string;judgeOverlap:boolean;jointRecovery:boolean;
  rules:{candidate:Check;baseline:Check};projection?:{writerId:string;text:string;sameText:boolean;check:Check};
};

const names:Record<string,[string,string]>={
  recovered:['已改善','Recovered'],clear_pair:['两版均达标','Both clear'],remaining:['仍有失败','Still failing'],
  regressed:['新增风险','New risk'],disputed:['复评有分歧','Split on candidate'],baseline_split:['原评分有分歧','Split on baseline'],
  stable:['原答复复评一致','Stable on repeat'],control_drift:['原答复复评分歧','Drift on repeat'],unknown:['证据不足','Unknown'],
  pending:['等待两人确认','Awaiting two reviewers'],split:['两人结论不同','Reviewers disagree'],
  variant:['两人倾向候选','Both prefer candidate'],delivered:['两人倾向原答复','Both prefer original'],tie:['两人均认为相当','Both voted tie'],
  archive:['存档候选','Archived candidate'],generation:['生成实验','Generation experiment'],
  local:['局部重放','Local replay'],repeat:['原答复复评','Repeat rating']
};
interface Props {path:string;binding:string;items:Recheck[];answer:string;reload:()=>void}
export function SemanticRechecks({path,binding,items,answer,reload}:Props){
  const {t}=useLang(),toast=useToast(),[busy,set]=useState(false);
  const show=(s:string)=>Object.hasOwn(names,s)?t(...names[s]):s;
  async function save(input:File|string){
    set(true);
    try{
      const data=typeof input==='string'?{compare:input}:JSON.parse(await input.text());
      await api(path+'/semantic',{body:{...data,binding}});
      reload();
    }catch(e){toast({text:message(e,t),error:true});}
    finally{set(false);}
  }
  return <div role="region" aria-label={t('语义复评','Semantic rechecks')}>
    <h3>{t('候选答复改善了什么？','What did the candidate improve?')}</h3>
    <small>{t('保留相同对话、评分标准和裁判，只换最后一条答复。结果仅供复核，不能放行。','Same dialogue, rubric and judges. Only the last answer changes. Diagnostic only.')}</small>
    <label className={styles.panelFile}>{t('导入候选与双评回执','Import candidate and two ratings')}
      <input type="file" accept=".json" disabled={busy} onChange={e=>{
        const file=e.target.files?.[0];if(file)void save(file);e.target.value='';
      }}/></label>
    {items.map(r=><details key={r.id} className={styles.finding}>
      <summary>{show(r.kind)} · {t('语义','Semantic')} {show(r.status)} · {t('规则','Rules')} {show(r.rules.candidate.status)}</summary>
      {r.judgeOverlap&&<p>{t('裁判与生成模型有重叠，需要独立复核。','A judge overlaps with a generating model. Independent review needed.')}</p>}
      <div className={styles.compare}>{[r.before,r.after].map((p,i)=><div key={i}>
        <b>{i?r.kind==='repeat'?show('repeat'):t('候选 · 未发送','Candidate · unsent'):t('实际发送','Delivered')}</b>
        <p>{i?r.text??answer:answer}</p>
        {p.rows.map(d=><p key={d.name}>{d.name} · {d.scores.join(' / ')} {d.blocking?'':t('仅观察','Advisory')}</p>)}
        {p.evidence.map((v,j)=><p key={j}>“{v.quote}”</p>)}
      </div>)}</div>
      {!!r.rules.candidate.loss.length&&<p>{t('原先通过但退步','Lost checks')} · {r.rules.candidate.loss.join(', ')}</p>}
      {r.projection&&<div>
        <b>{t('保留原组装，只换生成正文','Keep assembly, change generated text')} · {show(r.projection.check.status)}</b>
        <p>{r.projection.writerId} · {r.projection.check.fixed.join(', ')}</p>
        {!r.projection.sameText&&<><p>{r.projection.text}</p>
          <small>{t('重新组装后的文字不同，只复算规则，不沿用语义分数。','Text differs after assembly. Rules only. No transferred ratings.')}</small></>}
      </div>}
      {r.preference==='available'?<button className="button" disabled={busy} onClick={()=>void save(r.id)}>
        {t('提交两人盲评','Send for two blind reviews')}</button>:r.preference&&<p role="status">{show(r.preference)}</p>}
    </details>)}
  </div>;
}
