import {useState} from 'react';
import {api,message} from '../lib/api';
import {useToast} from '../lib/context';
import {useAbortableFetch} from '../lib/hooks';
import {useLang,type Translate} from '../lib/i18n';
import {name,type Case} from '../lib/badcases';
import {go} from '../lib/router';
import {Badge,Problem} from './Shared';
import type {Trial} from './RepairPanel';
import styles from './BadCases.module.css';

type Score={passed:number;unknown:number;failed:number;total:number};
type Pair={caseId?:string;trial:number;source:string;target?:string;before:string;after:string;reason?:string};
type Comparison={verified:boolean;before:Score;after:Score;pairs:Pair[];blockers:string[];regressions:number;
  risks:string[];additional:number;additionalFailures:number};
type Decision={sequence:number;action:string;note:string;createdMs:number;version?:string;agentHash?:string;actor:string;trialId:string};
type Receipt={at:number;stage:string;revision:number;mode:string;action:string};
type Snapshot={stage:string;revision:string;baseVersion:string;actions:string[];stale:boolean;decision:Decision|null;
  trials:Pick<Trial,'id'|'patch'|'status'>[];comparison:Comparison|null;history:Decision[];
  release:{state:string;mode?:string;history:Receipt[]}|null};

const terms:Record<string,[string,string]>={
  adopt:['采纳候选','Adopt candidate'],reject:['驳回候选','Reject candidate'],withdraw:['撤回决策','Withdraw decision'],
  track:['关联目标版本','Track build'],awaiting_decision:['等待人工决策','Awaiting decision'],
  evidence_required:['需补充回归证据','Regression evidence needed'],adopted:['已采纳，待关联版本','Adopted · build needed'],
  rejected:['已驳回','Rejected'],withdrawn:['已撤回','Withdrawn'],awaiting_build:['等待目标版本回执','Awaiting build evidence'],
  awaiting_release:['复测通过，等待发布回执','Verified · awaiting release receipt'],verifying:['复测证据不足','Verification incomplete'],
  drill:['发布演练中','Release drill'],drill_complete:['演练完成，未上线','Drill complete · no live release'],
  monitoring:['已全量，持续监测','Live · monitoring'],rollout:['灰度观察中','Rollout in progress'],
  rolled_back:['已回滚，问题重开','Rolled back · reopened'],reopened:['发现复发，问题重开','Recurrence · reopened'],
  stale:['证据变化，原决策已失效','Evidence changed · decision stale'],undo_pending:['等待撤销期结束','Undo period active'],
  local_only:['仅本地回执','Local evidence only'],unlinked:['未匹配到发布记录','No matching release'],
  incomplete_release:['发布证据不足，尚未结案','Incomplete release evidence'],
  superseded:['已有其他发布','Superseded'],observing:['观察中','Observing'],shadow:['影子流量','Shadow'],
  canary_5:['5% 灰度','5% canary'],canary_20:['20% 灰度','20% canary'],ab_50_50:['等流量 A/B','50/50 A/B'],
  full:['全量阶段','Full stage'],off:['关闭','Off'],'fixture-drill':['隔离演练','Isolated drill'],live:['线上','Live'],local:['本地','Local'],
  incomplete_trials:['重复轮次不全或批次不一致','Incomplete or mixed repeated trials'],
  unverified_target:['目标版本尚未通过回归','Target regression not verified'],missing_target:['缺少对应请求','Missing request'],
  incomplete_comparison:['还有失败或未定项','Unresolved comparison'],additional_failures:['新增请求有失败','Additional failures'],
  ambiguous_target:['存在多组匹配请求','Ambiguous match'],patch_not_observed:['送达路径未验证变更','Patch not observed on the delivery path']
};
const text=(key:string,t:Translate)=>Object.hasOwn(terms,key)?t(...terms[key]):name(key,t);
const locate=(trace:string)=>go('traces',{trace});

function ComparisonView({result:r,build}:{result:Comparison;build:Snapshot}){
  const {t}=useLang();
  return <>
    <b>{t('同类型问题答对成功率','Same-topic success rate')}</b>
    <div className={styles.compare}>{[r.before,r.after].map((s,i)=><div key={i}>
      <b>{i?build.decision?.version:build.baseVersion} · {s.total?(s.passed*100/s.total).toFixed(1)+'%':'—'}</b>
      <p>{s.passed} / {s.total} {t('答对','correct')} · {s.failed} {t('失败','failed')} · {s.unknown} {t('未定','unknown')}</p>
    </div>)}</div>
    <small>{t('固定原批次、同题型、同渠道与轮次，按请求统计。缺失或重复的匹配保留在分母。','Fixed original cohort, topic, channel and turn. Missing or ambiguous matches remain in the denominator.')}</small>
    <span>{t('正常转失败','Regressions')} {r.regressions} · {t('安全或授权异常','Safety or consent flags')} {r.risks.length}
      {r.additional>0&&' · '+t('未配对新请求','Unpaired requests')+' '+r.additional+' · '+t('其中失败','failed')+' '+r.additionalFailures}</span>
    {!!r.blockers.length&&<p className="quiet">{r.blockers.map(k=>text(k,t)).join(' · ')}</p>}
    <details><summary>{t('逐条对照送达记录','Compare delivered requests')}</summary>
      {r.pairs.map(p=><div className="actions" key={p.source}>
        <span>{p.caseId} #{p.trial}</span>
        <button className="link" onClick={()=>locate(p.source)}>{text(p.before,t)}</button> →
        {p.target?<button className="link" onClick={()=>locate(p.target!)}>{text(p.after,t)}</button>:text(p.after,t)}
        {p.reason&&<small>{text(p.reason,t)}</small>}</div>)}
      {r.risks.map(id=><button className="link" key={id} onClick={()=>locate(id)}>{t('风险请求','Risk')} · {id}</button>)}
    </details>
  </>;
}

function Actions({d,path,refresh}:{d:Snapshot;path:string;refresh:()=>void}){
  const {t}=useLang(),toast=useToast();
  const [selected,select]=useState(d.trials.find(v=>v.status==='ready_for_review')?.id??d.trials[0]?.id);
  const [note,write]=useState(''),[version,release]=useState(''),[agentHash,digest]=useState(''),[saving,save]=useState(false);
  const current=d.trials.find(v=>v.id===selected);
  const canChoose=d.actions.includes('reject');
  async function submit(action:string){
    const data=action==='track'?{version:version.trim(),agentHash:agentHash.trim()}:action==='withdraw'?{}:{trialId:selected};
    save(true);
    try{
      await api(path,{body:{action,note,revision:d.revision,...data}});
      toast({text:t('决策已记录','Decision recorded')});refresh();
    }catch(e){toast({text:message(e,t),error:true});}
    finally{save(false);}
  }
  function disabled(action:string){
    if(action==='adopt'&&current?.status!=='ready_for_review')return true;
    if(action==='track'&&(!version.trim()||!/^[a-f0-9]{64}$/.test(agentHash.trim())))return true;
    return saving||!note.trim();
  }
  if(!d.actions.length)return null;
  return <div className={styles.fix}>
    {canChoose&&<label className="field">{t('选择修复候选','Repair candidate')}
      <select value={selected} onChange={e=>select(e.target.value)}>
        {d.trials.map(({id,patch:p})=><option key={id} value={id}>
          {name(p.operator,t)} · {name(String(p.from),t)} → {name(String(p.to),t)} · {id.slice(0,8)}</option>)}</select>
    </label>}
    {d.actions.includes('track')&&<>
      <label className="field">{t('目标版本','Target version')}<input maxLength={128} value={version} onChange={e=>release(e.target.value)}/></label>
      <label className="field">{t('目标构建 SHA-256','Build SHA-256')}<input maxLength={64} value={agentHash} onChange={e=>digest(e.target.value)}/></label>
    </>}
    <label className="field">{t('决策理由','Decision reason')}<textarea rows={2} maxLength={600} value={note} onChange={e=>write(e.target.value)}/></label>
    <div className="actions">{d.actions.map(action=><button key={action} disabled={disabled(action)}
      className={['adopt','track'].includes(action)?'button primary':'button'} onClick={()=>void submit(action)}>{text(action,t)}</button>)}</div>
    <small>{t('这里只记录决策和跟踪目标。不会修改 Agent、发布或回滚。','These decisions only track a change. They never edit the agent, deploy or roll back.')}</small>
  </div>;
}

export function IterationPanel({trace:c,refresh}:{trace:Case;refresh:()=>void}){
  const {t}=useLang(),path='/api/v1/iterations/'+encodeURIComponent(c.traceId);
  const {data:d,error,retry}=useAbortableFetch<Snapshot>(c.regressionId||c.state==='inconclusive'?path:null);
  if(!d&&!error)return null;
  return <section aria-label={t('迭代与发布','Iteration and release')}>
    <div className="row spread wrap"><h2>{t('迭代与发布','Iteration and release')}</h2>
      <button className="link" onClick={refresh}>{t('核对最新证据','Refresh evidence')}</button></div>
    <Problem error={error} retry={retry}/>
    {d&&<>
      <div className="actions"><Badge tone={d.stale||['rolled_back','reopened'].includes(d.stage)?'bad':'info'}>{text(d.stage,t)}</Badge>
        <span>{d.baseVersion} {d.decision?.version&&' → '+d.decision.version}</span>
        {d.decision&&<small>{t('候选','Candidate')} · {d.decision.trialId.slice(0,8)}</small>}
      </div>
      {d.comparison&&<ComparisonView result={d.comparison} build={d}/>}
      {d.release&&<div>
        <div className="row spread wrap"><b>{t('发布回执','Release receipts')} · {d.release.state==='rolled_back'?t('已记录回滚','Rollback recorded'):text(d.release.state,t)}</b>
          <button className="link" onClick={()=>go('rollout')}>{t('查看发布台','Open rollout')}</button></div>
        {d.release.history.map(r=><p key={r.revision}>#{r.revision} · {text(r.mode,t)} · {text(r.stage,t)} · {new Date(r.at).toLocaleString()}</p>)}
      </div>}
      <Actions d={d} path={path} key={d.revision} refresh={refresh}/>
      {!!d.history.length&&<details><summary>{t('决策记录','Decision log')} · {d.history.length}</summary>
        {d.history.map(h=><div key={h.sequence} className={styles.finding}>
          <b>{text(h.action,t)} · {new Date(h.createdMs).toLocaleString()}</b><span>{h.note}</span>
          <small>{t('操作人','Actor')} · {h.actor}<br/>{h.trialId}{h.version&&<><br/>{h.version} · {h.agentHash}</>}</small>
        </div>)}
      </details>}
    </>}
  </section>;
}
