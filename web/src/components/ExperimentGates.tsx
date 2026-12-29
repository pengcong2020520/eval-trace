import { memo, useState } from 'react';
import { ArrowRight, Play } from 'lucide-react';
import { api, message } from '../lib/api';
import type { Stage } from '../lib/experiments';
import { isActive } from '../lib/experiments';
import { useAbortableFetch, useActiveJobPolling } from '../lib/hooks';
import { dateTime, duration, number, percent, useLang } from '../lib/i18n';
import { go,href } from '../lib/router';
import { EvidenceBadge } from './Identity';
import { Badge, Busy, CodeBlock, Problem } from './Shared';
import styles from '../pages/Experiments.module.css';

interface RegressionVersion {datasetId:string;versionId:string;version:number;count:number}
interface Capability {
  regressionVersions?:RegressionVersion[];
  available:boolean;reasonCodes:string[];source?:string;
  scope?:string;configDigest?:string;candidateVariant?:string;
}
interface Candidate {id:string;name?:string;accuracy:number;coverage:number;p95LatencyMs:number;costPerValid:number;
  currency?:string;sampleCount:number;isFrontier:boolean;dominatedBy?:string}
interface Frontier extends Capability {candidates?:Candidate[];runId?:string}
interface GateJob {
  regressionVersions?:RegressionVersion[];current?:boolean;blockedCaseCount?:number;
  details?:{versionId?:string;itemId?:string;status:string;passed:boolean;taskErrorCode?:string}[];
  id:string;stage:Stage;status:string;source:string;updatedAt:number;createdAt:number;reasonCodes:string[];
  configurationSha256?:string;
  modelApiCalls?:number;nativeModelApiCalls?:number;judgeApiCalls?:number;tokenEfficiency?:{cacheHitRate?:number};
  sampleCount?:number;passed?:number;failed?:number;cost?:number;currency?:string;
  releaseGate?:{passed:boolean;reasonCodes:string[]};progress?:{completed:number;total:number};
}
interface Gates {runs:GateJob[];capabilities:Record<Stage,Capability>;pareto:Frontier;calibration:Capability;
  meta:null|{scope:string;pass:boolean;source:string;caught:number;total:number;escaped:number;baselines:number}}
const root='/api/v1/experiments';

function FrontierTable({rows}:{rows:Candidate[]}) {
  const {t}=useLang();
  return <div className="table-wrap">
    <table><thead><tr>
      {[t('版本','Version'),t('样本','Cases'),t('准确率','Accuracy'),t('覆盖率','Coverage'),'P95',t('每次有效费用','Cost per valid'),t('位置','Position')].map(title=>
        <th key={title}>{title}</th>)}
    </tr></thead><tbody>
      {rows.map(item=><tr key={item.id}>
        <td className="break"><b>{item.name||item.id}</b></td><td>{number(item.sampleCount)}</td>
        <td>{percent(item.accuracy)}</td><td>{percent(item.coverage)}</td><td>{duration(item.p95LatencyMs)}</td>
        <td>{item.currency} {number(item.costPerValid,6)}</td>
        <td>{item.isFrontier?<Badge tone="teal">{t('前沿','Frontier')}</Badge>:
          <span className="small quiet">{t('被支配','Dominated by')} · {rows.find(r=>r.id===item.dominatedBy)?.name||item.dominatedBy||'—'}</span>}</td>
      </tr>)}
    </tbody></table>
  </div>;
}
function Evidence({frontier}:{frontier:Frontier}){
  const {t}=useLang();
  const recent=useAbortableFetch<{diagnostic:Candidate[][]}>(root+'/pareto');
  return <section className="card">
    <div className="title-row"><h2>{t('质量、成本与延迟','Quality, cost and latency')} · Pareto</h2></div>
    {frontier.available&&frontier.candidates?.length?<FrontierTable rows={frontier.candidates}/>:
      <div className="column pad">
        <b>{t('暂无可放行的真实模型对照','No live comparison available')}</b>
        <p className="quiet small">{t('同一批用例的准确率、覆盖率、P95 和有效费用都齐备后，才计算真实前沿。','Live comparisons require aligned inputs, accuracy, coverage, P95 and verified cost.')}</p>
      </div>}
    <Problem error={recent.error} retry={recent.retry}/>
    {recent.data?.diagnostic.map((group,i)=><details key={i} className={styles.evidence}>
      <summary>{t('诊断对比','Diagnostic comparison')} {i+1} · {group.length} {t('个版本','versions')}</summary>
      <FrontierTable rows={group}/>
    </details>)}
  </section>;
}
const HistoryEntry=memo(function HistoryEntry({entry}:{entry:GateJob}){
  const {t}=useLang(),[open,set]=useState(false);
  return <details className={styles.evidence} data-run-id={entry.id} onToggle={e=>set(e.currentTarget.open)}>
    <summary>
      <b>{entry.stage}</b> · {dateTime(entry.createdAt)} · {entry.status}
      {entry.sampleCount!=null&&' · '+t('通过 ','Passed ')+number(entry.passed)+' / '+number(entry.sampleCount)}
      {entry.current===false&&!isActive(entry.status)&&<Badge tone="warn">{t('已失效','Outdated')}</Badge>}
    </summary>
    {open&&<div className="column">
      <div className="row wrap small quiet">
        <EvidenceBadge source={entry.source}/>
        <span>{t('模型请求','Model calls')} {number(entry.modelApiCalls)}</span>
        <span>{t('智能体调用','Agent calls')} {number(entry.nativeModelApiCalls)}</span>
        <span>{t('裁判调用','Judge calls')} {number(entry.judgeApiCalls)}</span>
        <span>{t('缓存命中率','Cache hit rate')} {percent(entry.tokenEfficiency?.cacheHitRate)}</span>
        <span>{entry.currency} {number(entry.cost,5)}</span>
      </div>
      {entry.releaseGate&&<Badge tone={entry.releaseGate.passed?'good':'warn'}>
        {entry.releaseGate.passed?t('满足发布条件','Release eligible'):t('尚未满足发布条件','Release held')}</Badge>}
      {entry.reasonCodes?.map(reason=><p className="small" key={reason}>{message(reason,t)}</p>)}
      {entry.regressionVersions?.map(v=><div key={v.versionId} className="column">
        <b>{t('复核回归集','Reviewed regressions')} v{v.version} · {number(v.count)}</b>
        {entry.details?.filter(row=>row.versionId===v.versionId).map(row=><div className="row wrap small" key={row.itemId}>
          <a className="link" href={href('datasets',{dataset:v.datasetId,version:v.versionId,item:row.itemId})}>
            {t('查看冻结用例','Open frozen case')}</a>
          {row.status==='blocked'?message(row.taskErrorCode??'INPUT_NOT_REPLAYABLE',t):
            row.passed?t('通过','Passed'):t('未通过，请核对断言。','Failed. Check the assertions.')}
        </div>)}
      </div>)}
      <CodeBlock value={entry} label={t('执行记录','Run evidence')}/>
    </div>}
  </details>;
},(a,b)=>a.entry.id===b.entry.id&&a.entry.status===b.entry.status&&a.entry.updatedAt===b.entry.updatedAt&&a.entry.current===b.entry.current);

export default function ExperimentGates({refresh}:{refresh:()=>void}) {
  const {t}=useLang();
  const {loading,error,data,retry}=useAbortableFetch<Gates>(root+'/gates');
  const [submitted,set]=useState(''),[failure,setFailure]=useState<unknown>();
  const active=!!data?.runs.some(run=>isActive(run.status));
  useActiveJobPolling(active&&!loading,retry);
  const title={L1:t('规则检查','Rule checks'),security:t('安全边界','Security'),L2:t('模型裁判','Model judge'),L3:t('稳定性','Stability')};
  async function start(stage:Stage) {
    set(stage);setFailure(undefined);
    try {await api(root+'/gates',{body:{stage}});retry();refresh();}
    catch(e){setFailure(e);}finally{set('');}
  }
  function card(stage:Stage) {
    if(!data)return null;
    const cap=data.capabilities[stage];
    const latest=data.runs.find(r=>r.stage===stage);
    const stale=stage==='L1'&&latest&&!isActive(latest.status)&&(!cap.configDigest||latest.configurationSha256!==cap.configDigest);
    const run=stale?undefined:latest;
    const reason=cap.reasonCodes?.[0]??run?.reasonCodes?.[0];
    const busy=isActive(run?.status);
    const status=busy?t('执行中','Running'):run?.status==='passed'?t('通过','Passed'):run?.status==='failed'?t('未通过','Failed'):
      cap.available?t('可运行','Ready'):t('待准备','Prerequisite');
    return <article className={'card '+styles.stage} key={stage}>
      <div className="row spread wrap">
        <b>{stage==='security'?'':stage+' · '}{title[stage]}</b>
        <Badge dot tone={busy?'info':run?.status==='passed'?'good':run?.status==='failed'?'bad':'neutral'}>{status}</Badge>
      </div>
      <div>{run?.source||cap.source?<EvidenceBadge source={run?.source??cap.source}/>:<Badge>{t('需要真实模型','Live model required')}</Badge>}</div>
      {run&&<p className="small">{t('最近执行','Latest')} · {dateTime(run.updatedAt,true)}<br/>
        {run.progress?.total!=null?number(run.progress.completed)+' / '+number(run.progress.total):
          run.sampleCount!=null?t('通过 ','Passed ')+number(run.passed)+' / '+number(run.sampleCount):null}</p>}
      {reason&&<p className="small quiet">{message(reason,t)}</p>}
      {stale&&<p className="small danger">{t('配置或必测题已变，请重新运行。','Configuration or required cases changed. Run again.')}</p>}
      {!!run?.blockedCaseCount&&<p className="small danger">{number(run.blockedCaseCount)} {t('题无法评测，请查看执行记录。','blocked cases. Check the run history.')}</p>}
      {cap.regressionVersions?.map(v=><a className="link small" key={v.versionId} href={href('datasets',{dataset:v.datasetId,version:v.versionId})}>
        {t('必测回归集','Required regressions')} v{v.version} · {number(v.count)} {t('题','cases')}</a>)}
      {stage==='L1'&&cap.scope==='bundled-example'&&<p className="small quiet">
        {t('内置示例只验证评测流程，不能用于上线。','The built-in example tests the evaluation process only. It cannot authorize a release.')}</p>}
      {stage==='L1'&&cap.candidateVariant&&<p className="small quiet">{t('评测版本','Evaluated version')} · {cap.candidateVariant}</p>}
      {stage==='security'&&<p className="small quiet">{t('验证应用边界，未测模型抗注入能力。','Application boundary checks only. Model injection resistance is unmeasured.')}</p>}
      <span className="grow"/>
      {stage==='L2'&&cap.reasonCodes?.includes('HUMAN_CALIBRATION_REQUIRED')?
        <button className="link" onClick={()=>go('review',{tab:'align'})}>{t('去校准裁判','Calibrate judge')}<ArrowRight size={14}/></button>:
        <button className="button dense" disabled={!cap.available||active||!!submitted||loading} onClick={()=>start(stage)}>
          <Play size={13}/>{stage==='security'?t('运行安全检查','Run security'):t('运行 ','Run ')+stage}</button>}
    </article>;
  }
  return <div className="column">
    <Problem error={error||failure} retry={retry}/>
    {loading&&!data&&<Busy/>}
    {data&&<>
      <section className={styles.gates}>
        {card('L1')}{card('security')}
        {data.meta&&<article className={'card '+styles.stage}>
          <div className="row spread wrap"><b>{t('变异元评测','Meta-eval')}</b>
            <Badge tone={data.meta.pass?'good':'bad'}>{data.meta.pass?t('通过','Passed'):t('未通过','Failed')}</Badge></div>
          <div><EvidenceBadge source={data.meta.source}/> {t('仅限示例规则','Example rules only')}</div>
          <p className="small">{t('已检出变异','Mutations caught')} · {data.meta.caught} / {data.meta.total}</p>
          <p className="small quiet">{t('漏检','Escaped')} {data.meta.escaped} · {t('基准','Baselines')} {data.meta.baselines}</p>
        </article>}
        {card('L2')}{card('L3')}
      </section>
      <div className="card pad row spread wrap">
        <div><b>{t('裁判校准','Judge calibration')}</b>
          <p className="small quiet">{t('校准通过后仍需核对真实基线、模型与独立评测集。','Live gates also require the model, baseline and independent dataset.')}</p></div>
        <Badge tone={data.calibration.available?'good':'warn'}>{data.calibration.available?t('已发布','Published'):t('待校准','Pending')}</Badge>
      </div>
      <Evidence key={data.pareto.runId} frontier={data.pareto}/>
      <section className="card">
        <div className="title-row"><h2>{t('门禁执行记录','Gate history')}</h2><Badge>{data.runs.length}</Badge></div>
        {data.runs.length?data.runs.map(run=><HistoryEntry key={run.id} entry={run}/>):<p className="pad quiet">{t('可以先运行规则检查。','Run the rules gate to begin.')}</p>}
      </section>
    </>}
  </div>;
}
