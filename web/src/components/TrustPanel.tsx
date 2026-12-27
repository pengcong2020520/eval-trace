import {useState} from 'react';
import {api,message} from '../lib/api';
import {useToast} from '../lib/context';
import {useLang} from '../lib/i18n';
import type {Recheck} from './SemanticRechecks';
import styles from './BadCases.module.css';

type Movement={changed:string[];crossed:string[]};
type Probe={id:string;label?:string;target:string;recheckId:string;original:boolean;edit:boolean;errors:string[];
  semantic?:Movement;anchor?:{before:boolean;after:boolean}};
export type EvaluatorTrust={control?:Movement;edits:Probe[];
  candidates:{id:string;status:string;reasons:string[]}[]};
type Props={data:EvaluatorTrust;items:Recheck[];path:string;binding:string;original:string;reload:()=>void};
const causes:Record<string,[string,string]>={
  rule_missed_failure:['规则通过，双评仍失败','Rule pass missed a failure'],
  rule_unresolved:['规则仍有问题','Rule unresolved'],semantic_unresolved:['语义仍有问题或有分歧','Unresolved semantic checks'],
  judge_overlap:['裁判与生成模型重叠','Judge overlaps with writer'],no_repeat:['缺原答复复评','Original not re-rated'],
  rating_drift:['原文复评越过评分门槛','Control changed verdict'],unstable_check:['命中敏感检查项','Unstable rule'],
  no_blind_preference:['缺独立偏好确认','No independent preference']
};
function Calibration({item,original,text,path,binding,reload}:{item:Probe;text:string}&Pick<Props,'original'|'path'|'binding'|'reload'>){
  const {t}=useLang(),toast=useToast(),[busy,set]=useState(false);
  const value=(v:boolean)=>v?t('合格','Pass'):t('不合格','Fail');
  const opts=[t('两条都合格','Both pass'),t('两条都不合格','Both fail'),t('仅原答复合格','Only original passes'),t('仅修改后合格','Only edit passes')];
  async function save(i:number){
    set(true);
    try{
      await api(path+'/calibration',{body:{binding,target:item.target,before:i===0||i===2,after:i===0||i===3}});
      reload();
    }catch(e){toast({text:message(e,t),error:true});}
    finally{set(false);}
  }
  return <details className={styles.finding}><summary>{item.label??item.id} · {t('单项校准','Check calibration')}</summary>
    <div className={styles.compare}><p>{original}</p><p>{text}</p></div>
    {item.anchor?<p role="status">{t('人工意见','Human rating')} · {value(item.anchor.before)} → {value(item.anchor.after)}
      <br/>{t('规则结果','Rule')} · {value(item.original)} → {value(item.edit)}
      <br/>{item.errors.length?t('与人工意见冲突','Conflicts with human rating'):t('与人工意见一致','Matches human rating')}</p>:
    <><small>{t('只记录这一项的判断。提交后锁定，保留历史分数，不计入双人盲审。','One locked observation. It does not replace scores or blind votes.')}</small>
      <div>{opts.map((s,i)=><button key={s} disabled={busy} className="button" onClick={()=>void save(i)}>{s}</button>)}</div></>}
  </details>;
}
export function TrustPanel(props:Props){
  const {t}=useLang(),{data,items}=props;
  if(!items.length)return null;
  const title=(v:string)=>Object.hasOwn(causes,v)?t(...causes[v]):v;
  return <div role="region" aria-label={t('评测可信度','Evaluator reliability')}>
    <h3>{t('结论能支持验收吗？','What supports this verdict?')}</h3>
    {data.control&&<p>{t('同一裁判对同一原文改变通过结论的维度','Original verdict changes by judge')} · {data.control.crossed.join(', ')||t('无','None')}</p>}
    {data.candidates.map((r,i)=><p key={r.id}>#{i+1}　{r.reasons.map(title).join(' · ')||t('已交叉复核，仍需发布门禁','Corroborated. Release gates still apply.')}</p>)}
    {data.edits.map(item=><Calibration key={item.target} {...props} item={item} text={items.find(r=>r.id===item.recheckId)?.text??''}/>)}
  </div>;
}
