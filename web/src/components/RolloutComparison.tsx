import defaults from '../../../app/eval/rollout-defaults.json';
import { useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { api } from '../lib/api';
import { dateTime, number, percent, useLang } from '../lib/i18n';
import { explanation, releaseRoot } from '../lib/rollout';
import type { AB, Evidence, Overview } from '../lib/rollout';
import { Badge, Dialog, Problem } from './Shared';
import styles from '../pages/Rollout.module.css';

function Report({evidence}:{evidence:Evidence}){
  const {t}=useLang();
  const {arms,significance:s}=evidence;
  return <div className="column">
    <div className={styles.effect}>
      <div><span className="small">{t('用户平均采纳率差','User mean adoption lift')}</span>
        <b>{s.difference>0?'+':''}{number(100*s.difference,2)} {t('个百分点','pp')}</b></div>
      <div><span className="small">{t('置换检验','Permutation test')}</span>
        <b>p = {number(s.pValue,5)}</b></div>
    </div>
    <p className="quiet small">{t('按用户聚类，置换 ','User clusters · ')}{number(s.iterations)}{t(' 次',' permutations')} ·
      {' '}{s.significant?t('差异显著','Significant'):t('差异未达显著','Not significant')}</p>
    <div className="table-wrap">
      <table>
        <thead><tr><th>{t('指标','Metric')}</th><th>{t('稳定版','Stable')}</th><th>{t('候选版','Candidate')}</th></tr></thead>
        <tbody>
          <tr><td>{t('用户 / 任务','Users / tasks')}</td>{arms.map(a=><td key={a.variant}>{a.users} / {a.tasks}</td>)}</tr>
          <tr><td>{t('任务采纳率','Task adoption')}</td>{arms.map(a=><td key={a.variant}>{percent(a.taskAdoptionInterval.rate)}</td>)}</tr>
          <tr><td>Wilson 95%</td>{arms.map(a=><td key={a.variant}>{percent(a.taskAdoptionInterval.low)} – {percent(a.taskAdoptionInterval.high)}</td>)}</tr>
          <tr><td>{t('每次采纳成本','Cost per adoption')}</td>{arms.map(a=><td key={a.variant}>{number(a.costPerAdopted,3)} {a.currency}</td>)}</tr>
          <tr><td>ROI</td>{arms.map(a=><td key={a.variant}>{number(a.roi,3)}</td>)}</tr>
        </tbody>
      </table>
    </div>
  </div>;
}

function Simulation({close,baselineRate}:{close:()=>void;baselineRate:number}){
  const {t}=useLang();
  const [data,set]=useState<AB>(),[busy,lock]=useState(false),[error,setError]=useState<unknown>();
  async function simulate(form:FormData){
    const users=Number(form.get('size'));
    setError(undefined);lock(true);
    try {
      const body={stableUsers:users,canaryUsers:users,stableAdoptionRate:Number(form.get('stable'))/100,
        canaryAdoptionRate:Number(form.get('canary'))/100};
      set(await api<AB>(releaseRoot+'/simulate',{body}));
    }catch(e){setError(e);}finally{lock(false);}
  }
  return <Dialog wide title={t('A/B 模拟计算','A/B simulation')} close={close}>
    <form className="column" onChange={()=>set(undefined)}
      onSubmit={e=>{e.preventDefault();void simulate(new FormData(e.currentTarget));}}>
      <div className="row wrap"><Badge tone="warn">{t('合成数据','Synthetic data')}</Badge>
        <p className="quiet small">{t('每位用户模拟一次任务。结果不会写入线上证据或改变放量阶段。','One task per user. Simulation never changes live evidence or release state.')}</p>
      </div>
      <fieldset disabled={busy} className={styles.bind}>
        <label className="field">{t('稳定版采纳率 (%)','Stable adoption (%)')}<input type="number" min={0} max={100} required step="any" name="stable" defaultValue={baselineRate*100}/></label>
        <label className="field">{t('候选版采纳率 (%)','Candidate adoption (%)')}<input type="number" min={0} max={100} required step="any" name="canary" defaultValue={baselineRate*100}/></label>
        <label className="field">{t('每组用户','Users per arm')}<input type="number" min={1} max={1000} required name="size" defaultValue={defaults.simulation.usersPerArm}/></label>
      </fieldset>
      <button className="button primary" disabled={busy}>{t('计算模拟结果','Calculate simulation')}</button>
      <Problem error={error}/>
      {data?.evidence&&<Report evidence={data.evidence}/>}
      {data?.reasonCodes.map(code=><p className="small" key={code}>{explanation(code,t)}</p>)}
    </form>
  </Dialog>;
}

export default function RolloutComparison({data}:{data:Overview}){
  const {t}=useLang(),[show,open]=useState(false);
  const {ab,step,policy}=data;
  const randomized=step.current==='ab_50_50';
  const retained=step.current==='full'?data.history.find(row=>row.from==='ab_50_50'&&row.to==='full')?.experiment:null;
  const evidence=randomized?ab.evidence:retained;
  const split=randomized?ab.split:null;
  return <section className="card">
    <div className="title-row">
      <h2>{t('A/B 证据','A/B evidence')}</h2>
      <button className="button dense" onClick={()=>open(true)}><FlaskConical size={14}/>{t('模拟计算','Simulate')}</button>
    </div>
    <div className="pad column">
      {evidence?<><div className="row wrap">
        <Badge tone={evidence.canPromote?'good':'warn'}>{evidence.canPromote?t('达到对照要求','A/B checks passed'):t('不满足放量条件','Not eligible')}</Badge>
        {retained&&<span className="quiet small">{t('全量前的冻结结果','Frozen before promotion')}</span>}
      </div><Report evidence={evidence}/></>:<>
        <div className={styles.arms}>{[t('稳定版','Stable'),t('候选版','Candidate')].map((label,i)=>{
          const arm=split?.arms[i],n=arm?.users??(i?data.cohort.canary:data.cohort.stable);
          return <div key={label}>
            <span className="small quiet">{label}</span>
            <b>{number(n)} <small>{arm?t('人','users'):t('个任务','tasks')}</small></b>
            {arm&&<span className="small quiet">{number(arm.tasks)} {t('个任务','tasks')}</span>}
          </div>;
        })}</div>
        {!randomized&&<p className="small quiet">{t('到 50/50 阶段才建立随机对照组。此前的样本不计入实验。','Randomized arms start at 50/50. Earlier traffic is excluded.')}</p>}
      </>}
      {split&&<div className="small quiet">
        <p>{t('每组至少','Minimum per arm')} {number(split.required)} {t('人','users')} · {t('分流检验','Allocation test')} p = {number(split.probability,5)}</p>
        {policy.windowEnd&&<p>{t('观察截止','Window closes')} · {dateTime(Date.parse(policy.windowEnd))}</p>}
      </div>}
      {randomized&&ab.reasonCodes.map(code=><p className="small quiet break" key={code}>{explanation(code,t)}</p>)}
    </div>
    {show&&<Simulation baselineRate={policy.baselineRate} close={()=>open(false)}/>}
  </section>;
}
