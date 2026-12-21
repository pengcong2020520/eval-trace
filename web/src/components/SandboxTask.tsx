import { useState } from 'react';
import { ArrowUpRight, Check, RotateCcw, ThumbsDown, ThumbsUp } from 'lucide-react';
import { api, message } from '../lib/api';
import type { Job, RunState, Scenario } from '../lib/sandbox';
import { useLang, duration, object, pretty } from '../lib/i18n';
import { useToast } from '../lib/context';
import { href } from '../lib/router';
import { Conversation, Markdown } from './PayloadRenderer';
import { Badge, Busy, Problem } from './Shared';
import SandboxArtifact from './SandboxArtifact';
import styles from '../pages/SandboxPage.module.css';

export function SandboxTask({job,run,scenario,refresh,busy,setBusy}:{
  job:Job;run:RunState;scenario?:Scenario;refresh:()=>Promise<void>;busy:boolean;setBusy:(value:boolean)=>void;
}) {
  const {t}=useLang(),toast=useToast();
  const [error,setError]=useState<unknown>();
  const [revision,edit]=useState('');
  const [feedback,write]=useState('');
  const [saved,rate]=useState('');
  const turns=run.session.turns.filter(i=>i.taskId===job.taskId);
  const {status,stepIndex,totalSteps,reviseCount,threadId,taskId}=job;
  const waiting=status==='waiting',streaming=['queued','running'].includes(status);
  const confirmable=waiting||status==='proposed';
  const retryable=['failed','unconfirmed'].includes(status);
  const labels:Record<string,string>={
    running:t('生成中','Generating'),queued:t('排队中','Queued'),waiting:t('等待确认','Awaiting confirmation'),
    completed:t('已完成','Completed'),failed:t('失败','Failed'),unconfirmed:t('执行中断','Interrupted'),
    'needs-review':t('需要复核','Needs review'),cancelled:t('已取消','Cancelled'),proposed:t('待授权','Needs approval'),
  };
  async function act(name:string,fields:Record<string,string>={}) {
    setBusy(true);setError(undefined);
    try {
      const result=await api<{queued?:boolean}>('/tasks/'+name,{body:{threadId,taskId,...fields}});
      if(name==='feedback') {
        rate(fields.rating);
        toast(result.queued?t('反馈已进入复核队列','Feedback queued for review'):t('反馈已保存','Feedback saved'));
      } else {
        edit('');write('');rate('');
      }
      // SSE may deliver a new step while its confirmation is still in flight.
      // Keep related actions locked through the authoritative state refresh.
      try { await refresh(); }
      catch {toast({text:t('操作已保存，暂时无法刷新。请重新加载核对。','Action saved. Reload to check the latest state.'),error:true});}
    }catch(e){setError(e);}finally{setBusy(false);}
  }
  return <article className={'card pad column '+styles.task} data-testid="sandbox-task">
    <div className="row spread wrap">
      <Badge tone={status==='completed'?'good':waiting?'warn':retryable?'bad':'neutral'} dot>
        {Object.hasOwn(labels,status)?labels[status]:status}</Badge>
      <span className="small quiet">{t('步骤','Step')} {stepIndex+1} / {totalSteps} · {job.stepId}</span>
    </div>
    <Conversation items={[{role:'user',content:job.prompt||t('未记录原始请求','Prompt not recorded')}]}/>
    {turns.map(turn=><section key={turn.id} className={styles.turn}>
      <div className="row spread">
        <b className="small">AI · {t('步骤','Step')} {turn.stepIndex+1}
          {turn.reviseCount>0?' · '+t('修订 ','Revision ')+turn.reviseCount:''}</b>
        <a className="small" href={href('traces',{trace:turn.traceId})}>{duration(turn.elapsedMs)} · {t('查看链路','View trace')}<ArrowUpRight size={13}/></a>
      </div>
      {turn.reply&&<Markdown text={turn.reply}/>}
    </section>)}
    {job.partialReply&&status!=='completed'&&!waiting&&<section aria-live="polite">
      <b className="small">{streaming?t('AI 正在回复','AI responding'):t('未完成的输出','Incomplete output')}</b>
      <Markdown text={job.partialReply}/></section>}
    {streaming&&!job.partialReply&&<Busy label={labels[status]}/>}
    {status==='proposed'&&<pre>{pretty(job.proposal)}</pre>}
    {job.error!=null&&<div className="column">
      <p className="danger">{message(object(job.error).code,t)}</p>
      <details className="small break"><summary>{t('失败详情','Failure details')}</summary><pre>{pretty(job.error)}</pre></details>
    </div>}
    {status==='unconfirmed'&&<p>{t('服务在运行中重启。重试前请核对工作区，任务不会自动重放。','Server restarted. Check the workspace before retrying. No automatic replay.')}</p>}
    {job.artifacts?.map(file=><SandboxArtifact key={file.path+file.sha256} file={file} job={job}/>)}
    <Problem error={error}/>
    {waiting&&<details className={styles.revise} key={stepIndex+'-'+reviseCount}>
      <summary>{t('提出修订','Request changes')} · {reviseCount} / 10</summary>
      <div className="column">
        {scenario?.revision&&<button className="link" onClick={()=>edit(scenario.revision)}>{t('使用示例修订','Use sample revision')}</button>}
        <textarea value={revision} aria-label={t('修订要求','Revision')} rows={3} onChange={e=>edit(e.target.value)}/>
        <div><button className="button dense" disabled={busy||reviseCount>=10||!revision.trim()} onClick={()=>act('revise',{text:revision})}>
          {t('提交修订','Submit revision')}</button></div>
      </div>
    </details>}
    {(confirmable||streaming||retryable||status==='needs-review')&&<div className="actions">
      {confirmable&&<button className="button primary" disabled={busy} onClick={()=>act('confirm')}><Check size={15}/>
        {waiting?t('确认并继续','Confirm and continue'):t('授权执行','Approve')}</button>}
      {retryable&&<button className="button" disabled={busy} onClick={()=>act('retry')}><RotateCcw size={14}/>{t('重试','Retry')}</button>}
      <button className="button" disabled={busy} onClick={()=>act('cancel')}>{t('取消任务','Cancel task')}</button>
    </div>}
    {['waiting','completed','failed'].includes(status)&&<div className={'row '+styles.feedback}>
      <input placeholder={t('可选，补充反馈','Optional feedback')} aria-label={t('反馈','Feedback')}
        maxLength={4000} value={feedback} onChange={e=>write(e.target.value)}/>
      {(['up','down'] as const).map((value,i)=><button key={value} className={'button dense '+(saved===value?'active':'')} aria-pressed={saved===value}
        disabled={busy} onClick={()=>act('feedback',{rating:value,text:feedback})}>
        {i?<ThumbsDown size={14}/>:<ThumbsUp size={14}/>}{i?t('需改进','Improve'):t('有用','Helpful')}</button>)}
    </div>}
  </article>;
}
