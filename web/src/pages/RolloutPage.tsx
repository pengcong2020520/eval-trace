import defaults from '../../../app/eval/defaults.json';
import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, History, RefreshCw, RotateCcw } from 'lucide-react';
import { api, ApiError, message } from '../lib/api';
import { useToast } from '../lib/context';
import { useAbortableFetch, useActiveJobPolling } from '../lib/hooks';
import { dateTime, number, useLang } from '../lib/i18n';
import { go } from '../lib/router';
import { explanation, path, releaseRoot, stepName } from '../lib/rollout';
import type { Incident, Overview } from '../lib/rollout';
import { Badge, Busy, Dialog, IconButton, Problem } from '../components/Shared';
import { TraceDrawer } from '../components/TraceDetail';
import RolloutComparison from '../components/RolloutComparison';
import RolloutConfig from '../components/RolloutConfig';
import { Incidents, Thresholds, TraceRows } from '../components/RolloutSafety';
import styles from './Rollout.module.css';

function Track({data}:{data:Overview}){
  const {t}=useLang(),index=path.indexOf(data.step.current);
  return <ol className={styles.track} aria-label={t('放量进度','Release progress')}>
    {path.map((id,i)=><li key={id} aria-current={i===index?'step':undefined} data-done={i<index}>
      <span>{i<index?<Check size={16}/>:i+1}</span><b>{stepName(id,t)}</b>
    </li>)}
  </ol>;
}

function RecordList({data}:{data:Overview}){
  const {t}=useLang();
  return <section className="card">
    <div className="title-row">
      <h2><History size={17}/> {t('变更记录','Release history')}</h2>
      <Badge>{number(data.history.length)}</Badge>
    </div>
    {!data.history.length&&<p className="pad quiet small">{t('尚无版本变更。','No changes yet.')}</p>}
    {data.history.map(row=><details key={row.revision} className={styles.record}>
      <summary>
        <span className="row wrap">
          <span className="quiet mono tiny">#{row.revision}</span>
          <b>{row.action==='configure'?t('保存配置','Configured'):stepName(row.from,t)+' → '+stepName(row.to,t)}</b>
          {row.drill&&<Badge tone="info">{t('演练','Drill')}</Badge>}
          {row.action==='auto_rollback'&&<Badge tone="bad">{t('自动回滚','Auto rollback')}</Badge>}
          <span className="grow truncate">{row.actor}</span>
          <span className="quiet small">{dateTime(row.at)}</span>
        </span>
      </summary>
      <div className="column pad small break">
        <p>{t('版本','Versions')} · {row.stableVersion} / {row.canaryVersion}</p>
        <p>{t('原因','Reason')} · {row.reason==='console'?t('控制台配置','Console update'):row.reason}</p>
        {!!row.bypassedForDrill?.length&&<p>{t('演练时仍未满足','Still unmet at rehearsal')} · {row.bypassedForDrill.map(code=>explanation(code,t)).join(' ')}</p>}
      </div>
    </details>)}
  </section>;
}

function Release({data,refresh,loading}:{data:Overview;refresh:()=>void;loading:boolean}){
  const {t}=useLang(),toast=useToast();
  const {revision,policy:p,step,shadow}=data;
  const [dialog,open]=useState<'advance'|'rollback'|null>(null);
  const [error,setError]=useState<unknown>(),[reason,write]=useState('');
  const [request,lock]=useState(false),[dirty,mark]=useState(false);
  const [trace,inspect]=useState('');
  const off=step.current==='off',busy=request||loading;
  const drill=data.drill||off&&data.drillAvailable;
  const allowed=step.ready||data.drill&&!off&&!!step.next;
  const label=step.next?stepName(step.next,t):'';
  const advance=off?(drill?t('开始影子演练','Start shadow drill'):t('开始影子试跑','Start shadow')):
    (drill?t('演练至 ','Rehearse '):t('推进至 ','Advance to '))+label;
  const rollback=t('紧急回滚','Emergency rollback');
  const rollbackDialog=dialog==='rollback';
  function close(){open(null);write('');setError(undefined);}
  async function send(action:string,body:Record<string,unknown>,success:string){
    if(request)return;
    lock(true);setError(undefined);
    try {
      await api(releaseRoot+'/'+action,{method:action==='config'?'PATCH':'POST',body});
      close();refresh();toast(success);
    }catch(e){
      if(e instanceof ApiError&&['RELEASE_CHANGED','INCIDENT_CHANGED','RELEASE_GATE_BLOCKED'].includes(e.code)){
        close();refresh();toast({text:message(e,t),error:true});
      }else setError(e);
    }finally{lock(false);}
  }
  function change(action:'claim'|'resolve',issue:Incident,reason?:string){
    const mode=issue.snapshot.drill&&data.drillAvailable?'fixture-drill':undefined;
    void send('incidents/'+issue.revision+'/'+action,{reason,mode},
      action==='claim'?t('已认领回滚事件','Incident claimed'):t('已记录恢复核验','Recovery recorded'));
  }
  function apply(){
    if(!dialog||!reason.trim())return;
    if(rollbackDialog)void send('rollback',{revision,reason},t('已回滚，请核验稳定版恢复情况。','Rolled back. Verify stable traffic recovery.'));
    else void send('advance',{target:step.next,revision,reason,mode:drill?'fixture-drill':undefined},
      (drill?t('已演练至 ','Rehearsed '):t('已推进至 ','Advanced to '))+label);
  }
  return <>
    <section className={'card '+styles.release}>
      <div className="row spread wrap">
        <div className="row wrap grow">
          <h2 className="break">{p.agentId}</h2>
          <Badge dot tone={drill?'info':off?'neutral':'teal'}>{drill?t('回放演练','Replay drill'):data.live?t('真实环境','Live environment'):t('本地模式','Local')}</Badge>
          <span className="quiet small">#{revision}</span>
        </div>
        <div className="actions">
          {!off&&<button className="button destructive" disabled={busy} onClick={()=>open('rollback')}><RotateCcw size={14}/>{rollback}</button>}
          {step.next&&<button className="button primary" disabled={!allowed||dirty||busy} onClick={()=>open('advance')}>
            {advance} <ArrowRight size={14}/></button>}
        </div>
      </div>
      <Track data={data}/>
      {drill&&<p className={styles.drill}>{t('演练只验证操作流程，不接入真实用户，也不产生发布凭据。','Rehearsal exercises the workflow without live users or production evidence.')}</p>}
      {off?<RolloutConfig data={data} busy={busy} changed={mark}
        save={values=>void send('config',{revision,...values},t('配置已保存，尚未放量。','Configuration saved. Traffic is still off.'))}/>:
        <div className={styles.live}>
          <div className="row spread wrap">
            <div className="row wrap">
              <span className="break">{t('稳定版','Stable')} <b>{p.stableVersion}</b></span>
              <ArrowRight size={14}/><span className="break">{t('候选版','Candidate')} <b>{p.canaryVersion}</b></span>
            </div>
            {step.startedAt&&<span className="small quiet">{t('本阶段开始','Started')} · {dateTime(step.startedAt)}</span>}
          </div>
          {step.current==='shadow'&&<div className="row wrap small">
            <b>{t('真实影子样本','Live shadow samples')} {shadow.live} / {defaults.shadowSamples}</b>
            <span>{t('完成','Completed')} {shadow.completed}</span>
            <span className={shadow.failed?'danger':'quiet'}>{t('失败','Failed')} {shadow.failed} {shadow.lastErrorCode}</span>
          </div>}
        </div>}
      <div className="row spread wrap">
        <div className="row wrap">{data.stages.map(stage=><Badge key={stage.stage} tone={stage.passed?'good':stage.status==='failed'?'bad':'neutral'} dot>
          {stage.stage==='security'?t('安全','Security'):stage.stage} · {stage.passed?t('已通过','Passed'):stage.status==='failed'?t('未通过','Failed'):t('待验证','Pending')}
        </Badge>)}</div>
        <button className="link" onClick={()=>go('experiments',{tab:'gates'})}>{t('查看门禁','View gates')}<ArrowUpRight size={14}/></button>
      </div>
      {!!step.blockers.length&&<div className={styles.held}>
        <b>{t('推进前还需满足','Pending requirements')}</b>
        <ul>{step.blockers.map(code=><li key={code}>{explanation(code,t)}</li>)}</ul>
      </div>}
      {!dialog&&<Problem error={error} retry={refresh}/>}
    </section>
    <div className={styles.board}>
      <Thresholds data={data} inspect={inspect}/>
      <RolloutComparison data={data}/>
      <Incidents data={data} inspect={inspect} change={change} busy={busy}/>
    </div>
    <div className={styles.lower}>
      <RecordList data={data}/>
      <section className="card">
        <div className="title-row">
          <h2>{t('近期运行链路','Recent runtime traces')}</h2>
          <button className="link" onClick={()=>go('traces',{source:'runtime'})}>{t('查看全部','View all')}<ArrowUpRight size={14}/></button>
        </div>
        <div className="pad column">
          <p className="small quiet">{t('所有版本的运行记录，护栏仅使用符合条件的样本。','Across all versions. Only eligible samples count toward safety checks.')}</p>
          {data.recent.length?<TraceRows items={data.recent} inspect={inspect}/>:<p className="quiet small">{t('暂无运行记录。','No runtime samples yet.')}</p>}
        </div>
      </section>
    </div>
    {dialog&&<Dialog title={rollbackDialog?rollback:advance} close={close} footer={<>
      <button className="button" onClick={close} disabled={busy}>{t('取消','Cancel')}</button>
      <button className={rollbackDialog?'button destructive':'button primary'} disabled={!reason.trim()||busy}
        onClick={apply}>{rollbackDialog?t('确认回滚','Confirm rollback'):t('确认推进','Confirm step')}</button>
    </>}>
      <div className="column">
        <b className="break">{p.stableVersion} → {p.canaryVersion} · {stepName(step.current,t)} → {rollbackDialog?stepName('off',t):label}</b>
        {rollbackDialog?<p>{t('停止向候选版分流，封锁本次构建并创建待恢复事件。','Stop candidate traffic, block the build and open a recovery incident.')}</p>:
          drill?<p className={styles.drill}>{t('这次操作只会推进演练，不会放行真实流量。','This advances the rehearsal only. No live traffic will be released.')}</p>:
            <p>{t('服务端将重新核验版本、放量阶段和门禁证据。','The server rechecks the versions, release step and evidence.')}</p>}
        <label className="field">{t('操作原因','Reason for change')}
          <textarea autoFocus maxLength={300} rows={3} value={reason} onChange={e=>write(e.target.value)}/>
        </label>
        <Problem error={error}/>
      </div>
    </Dialog>}
    {trace&&<TraceDrawer id={trace} waterfall close={()=>inspect('')}/>}
  </>;
}

export default function RolloutPage(){
  const {t}=useLang(),{data,error,loading,retry}=useAbortableFetch<Overview>(releaseRoot+'/overview');
  useActiveJobPolling(!loading&&!!data?.stages.some(s=>['queued','running'].includes(s.status)),retry);
  return <div className="page">
    <div className="page-head wrap">
      <h1>{t('灰度发布','Rollout')}</h1>
      <div className="actions">
        {data&&<span className="quiet small">{t('更新于','As of')} {dateTime(data.at)}</span>}
        <IconButton label={t('刷新发布状态','Refresh release')} onClick={retry}><RefreshCw size={15}/></IconButton>
      </div>
    </div>
    <Problem error={error} retry={retry}/>
    {loading&&!data&&<Busy/>}
    {data&&<Release key={data.revision} data={data} refresh={retry} loading={loading}/>}
  </div>;
}
