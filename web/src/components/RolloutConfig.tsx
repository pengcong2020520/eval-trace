import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { useLang } from '../lib/i18n';
import type { Overview } from '../lib/rollout';
import { Badge } from './Shared';
import styles from '../pages/Rollout.module.css';

interface Props {
  data:Overview;busy:boolean;changed:(active:boolean)=>void;
  save:(values:Record<string,unknown>)=>void;
}
export default function RolloutConfig({data,busy,changed,save}:Props){
  const {t}=useLang(),{policy:p,versions}=data;
  const [changedLocally,mark]=useState(false),[invalid,warn]=useState('');
  function version(name:'stableVersion'|'canaryVersion',label:string) {
    return <label className="field">{label}
      {versions.length?<select required name={name} defaultValue={p[name]??''}>
        <option value="">{t('选择版本','Choose version')}</option>
        {versions.map(v=><option key={v.variant} disabled={p.blockedHashes.includes(v.hash)} value={v.variant}>
          {v.variant} · {v.version}{p.blockedHashes.includes(v.hash)?t('（已回滚）',' (blocked)'):''}
        </option>)}
      </select>:<input required maxLength={128} defaultValue={p[name]??''} name={name}
        placeholder={name==='stableVersion'?t('例如 v1','e.g. v1'):t('例如 v2','e.g. v2')}/>}
    </label>;
  }
  function field(key:string,name:string,value:number,min=0,max?:number,integer=false) {
    return <label className="field" key={key}>{name}
      <input type="number" required min={min} max={max} name={key} step={integer?'1':'any'}
        defaultValue={Number(value.toFixed(8))}/>
    </label>;
  }
  function submit(body:FormData) {
    const n=(name:string)=>Number(body.get(name));
    const stableVersion=String(body.get('stableVersion')).trim(),canaryVersion=String(body.get('canaryVersion')).trim();
    if(!stableVersion||!canaryVersion||stableVersion===canaryVersion){
      warn(t('稳定版和候选版必须是不同版本。','Choose two distinct versions.'));return;
    }
    if(n('baselineRate')+n('mde')>=100){
      warn(t('基准采纳率和最小可检测提升的总和应低于 100%。','Baseline plus minimum detectable effect must be below 100%.'));return;
    }
    save({stableVersion,canaryVersion,currency:body.get('currency'),unitAdoptedValue:n('unitAdoptedValue'),
      minUsersPerArm:n('minUsersPerArm'),minTasksPerArm:n('minTasksPerArm'),baselineRate:n('baselineRate')/100,mde:n('mde')/100,
      thresholds:{minSamples:n('minSamples'),maxP95Ms:n('maxP95Ms'),maxAvgCost:n('maxAvgCost'),
        maxErrorRate:n('maxErrorRate')/100,maxReviewRate:n('maxReviewRate')/100}});
  }
  const limits=p.thresholds;
  return <form className={'column '+styles.config}
    onChange={()=>{changed(true);mark(true);warn('');}}
    onSubmit={e=>{e.preventDefault();if(!busy)submit(new FormData(e.currentTarget));}}>
    <div className="row spread wrap">
      <h3><SlidersHorizontal size={16}/> {t('版本与护栏','Versions and thresholds')}</h3>
      {p.canaryVersion&&!changedLocally&&<Badge tone="teal">{t('已绑定','Bound')}</Badge>}
    </div>
    <div className={styles.bind}>
      {version('stableVersion',t('稳定版','Stable version'))}
      {version('canaryVersion',t('候选版','Candidate version'))}
      <label className="field">{t('计费货币','Currency')}
        <select name="currency" defaultValue={p.currency}><option>CNY</option><option>USD</option></select>
      </label>
    </div>
    <div className={styles.limits}>
      {field('minSamples',t('最少样本数','Minimum samples'),limits.minSamples,5,undefined,true)}
      {field('maxErrorRate',t('错误率上限 (%)','Max error rate (%)'),limits.maxErrorRate*100,0,100)}
      {field('maxReviewRate',t('复核率上限 (%)','Max review rate (%)'),limits.maxReviewRate*100,0,100)}
      {field('maxP95Ms',t('P95 上限 (ms)','Max P95 (ms)'),limits.maxP95Ms)}
      {field('maxAvgCost',t('平均费用上限','Max mean cost'),limits.maxAvgCost)}
    </div>
    <details>
      <summary>{t('A/B 样本量与收益假设','A/B sample size and value assumptions')}</summary>
      <div className={styles.limits}>
        {field('minUsersPerArm',t('每组最少用户','Min users per arm'),p.minUsersPerArm,5,undefined,true)}
        {field('minTasksPerArm',t('每组最少任务','Min tasks per arm'),p.minTasksPerArm,5,undefined,true)}
        {field('baselineRate',t('基准采纳率 (%)','Baseline adoption (%)'),p.baselineRate*100,1,99)}
        {field('mde',t('最小提升 (百分点)','Min lift (pp)'),p.mde*100,0.1,50)}
        {field('unitAdoptedValue',t('单次采纳价值','Value per adoption'),p.unitAdoptedValue)}
      </div>
    </details>
    {invalid&&<p className="danger small" role="alert">{invalid}</p>}
    <div className="row spread wrap">
      <p className="quiet small">{t('仅在未放量时可修改。保存后仍需手动启动影子试跑。','Editable while off. Saving does not start shadow traffic.')}</p>
      <button disabled={busy||!changedLocally} className="button">{t('保存配置','Save configuration')}</button>
    </div>
  </form>;
}
