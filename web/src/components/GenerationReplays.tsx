import {useState} from 'react';
import {api,message} from '../lib/api';
import {useToast} from '../lib/context';
import {useLang} from '../lib/i18n';
import styles from './BadCases.module.css';

type Run={id:string;slot:number;status:string;controlText?:string;variantText?:string;
  control:{reason?:string};variant:{reason?:string}};
export type Reproduction={
  attempts:{writerId:string;delivered:boolean;key?:string;sealed?:boolean;policyId?:string;reason?:string}[];
  peers?:{outputs:number;trials:{traceId:string;trial:number;spanId:string;same:boolean}[]};
  linked:{spanId:string;writerId:string;field:string;status:string;controlReason?:string;variantReason?:string}[];
  series:{series:string;spanId:string;field:string;repeat:number;trials:Run[];matched:number;
    missing:number[];status:string;blocked:{slot:number;arm:string;reason:string}[]}[];
};
const labels:Record<string,[string,string]>={
  retry_mismatch:['对照指向另一次生成','Different attempt'],blocked:['有输出被拦截','Blocked output'],
  regressed:['出现退步','Regression'],control_drift:['复跑变分','Score drift'],text_drift:['复跑原文不同','Text drift'],
  incomplete:['还缺复跑','Incomplete series'],unsealed:['缺少模型版本或参数指纹','Missing revision or settings'],
  earlier_conflict:['与已有实验冲突','Conflicting evidence'],insufficient_checks:['可执行检查不足','Insufficient checks'],
  replicated:['已多次复现局部影响','Replicated local effect'],control_blocked:['原条件被拦截','Control blocked'],
  variant_blocked:['变更组被拦截','Variant blocked'],baseline_mismatch:['未复现原文','Original text not reproduced']
};
export function GenerationReplays({data,path,binding,reload}:{data:Reproduction;path:string;binding:string;reload:()=>void}){
  const {t}=useLang(),toast=useToast(),[busy,set]=useState(false);
  const word=(s:string)=>Object.hasOwn(labels,s)?t(...labels[s]):s;
  if(!data.attempts.length)return null;
  async function send(file:File){
    set(true);
    try{
      const change=JSON.parse(await file.text());
      await api(path+'/reproduce',{body:{binding,change}});
      reload();
    }catch(e){toast({text:message(e,t),error:true});}
    finally{set(false);}
  }
  return <details className={styles.finding}>
    <summary>{t('相同输入能复现吗？','Can this generation be repeated?')} {data.series.map(s=>word(s.status)).join(' · ')}</summary>
    <p>{t('按实际发出的答复区分重试。至少三组对照，固定生成条件，原文和失败项均复现才支持定位。','Bind the delivered attempt. At least three fixed-condition pairs must reproduce the text and failure.')}</p>
    {data.attempts.map(a=><p key={a.writerId}>
      <b>{a.delivered?t('已送达','Delivered'):t('其他尝试','Other attempt')}</b> · {a.writerId}　{a.reason} {a.policyId}
      <br/>{a.sealed?t('参数已绑定','Settings bound'):word('unsealed')} · <code style={{overflowWrap:'anywhere'}}>{a.key}</code></p>)}
    {data.peers&&<p>{t('同条件请求数','Matched requests')} {data.peers.trials.length} · {t('不同输出','Distinct outputs')} {data.peers.outputs}</p>}
    {data.linked.map(l=><p key={l.spanId}>{l.field} · {l.writerId} · {word(l.status)} {l.controlReason} {l.variantReason}</p>)}
    {data.series.map(s=><div key={s.series}>
      <b>{s.field} · {word(s.status)}</b>　{s.spanId}
      <p>{t('收齐','Collected')} {s.trials.length}/{s.repeat} · {t('复现原文','Exact controls')} {s.matched}
        {!!s.missing.length&&' · '+t('缺少轮次','Missing')+' '+s.missing.join(', ')}</p>
      {s.trials.map(r=><div key={r.id} className={styles.compare}>
        <p>#{r.slot} {t('原条件','Control')} · {r.control.reason??r.controlText??'—'}</p>
        <p>#{r.slot} {t('变更组','Variant')} · {r.variant.reason??r.variantText??'—'}</p>
      </div>)}
    </div>)}
    <label className={styles.panelFile}>{t('导入一组复跑','Import a repeat pair')}
      <input type="file" accept=".json" disabled={busy} onChange={e=>{
        const f=e.target.files?.[0];if(f)void send(f);e.target.value='';
      }}/></label>
  </details>;
}
