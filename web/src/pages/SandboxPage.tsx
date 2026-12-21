import { useEffect, useRef, useState } from 'react';
import { History, Paperclip, Play, Plus, Search, Send, SquareTerminal, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useWorkspace } from '../lib/context';
import { useAbortableFetch, useActiveJobPolling, useEventStream } from '../lib/hooks';
import { dateTime, useLang } from '../lib/i18n';
import { useQueryState } from '../lib/router';
import { reduceEvent, send, sum, upload } from '../lib/sandbox';
import type { FileRef, RunState, Scenario, SessionInfo } from '../lib/sandbox';
import { Badge, Busy, Dialog, Empty, IconButton, Pager, Problem } from '../components/Shared';
import { SandboxTask } from '../components/SandboxTask';
import styles from './SandboxPage.module.css';

function SessionHistory({choose,close}:{choose:(id:string)=>void;close:()=>void}){
  const {t}=useLang();
  const [offset,move]=useState(0),[q,search]=useState('');
  const params=new URLSearchParams({q,limit:'12',offset:String(offset)});
  const {data,error,loading,retry}=useAbortableFetch<{sessions:(SessionInfo&{updatedAt:number})[];limit:number;offset:number;total:number}>('/sessions?'+params);
  return <Dialog title={t('历史会话','Session history')} close={close}>
    <div className="column">
      <div className="search"><Search size={16}/>
        <input type="search" autoFocus aria-label={t('搜索会话','Search sessions')} placeholder={t('按会话名称搜索','Search by session name')}
          value={q} maxLength={150} onChange={e=>{search(e.target.value);move(0);}}/></div>
      <Problem error={error} retry={retry}/>
      {loading&&!data&&<Busy/>}
      {data?.total===0&&<Empty title={t('没有匹配的会话','No matching sessions')}/>}
      {data?.sessions.map(s=><button type="button" className={styles.previous} key={s.id} onClick={()=>choose(s.id)}>
        <b className="truncate">{s.name}</b><span className="quiet small">{dateTime(s.updatedAt,true)}</span>
      </button>)}
      {data&&<Pager {...data} change={move}/>}
    </div>
  </Dialog>;
}

function Run({thread,scenario,refresh,busy,setBusy}:{
  thread:string;scenario?:Scenario;refresh:number;busy:boolean;setBusy:(value:boolean)=>void;
}) {
  const {t}=useLang(),{user}=useWorkspace();
  const [state,set]=useState<RunState>();
  const url='?threadId='+encodeURIComponent(thread);
  const channel=useEventStream('/events'+url,event=>set(prev=>reduceEvent(prev,event,thread,user.id)));
  const initial=useAbortableFetch<RunState>('/state'+url);
  const {retry,data}=initial;
  async function reconcile() {
    const data=await api<RunState>('/state'+url);
    set(prev=>reduceEvent(prev,{type:'state',id:0,data},thread,user.id));
  }
  useEffect(()=>{
    // A snapshot must never replace later deltas from an already connected stream.
    if(data)set(old=>reduceEvent(old,{type:'state',id:0,data},thread,user.id));
  },[data,thread,user.id]);
  useEffect(()=>{if(refresh&&channel!=='live')retry();},[refresh,retry,channel]);
  const active=state?.queue.jobs.some(j=>['running','queued'].includes(j.status));
  useActiveJobPolling(Boolean(active)&&channel!=='live'&&!initial.loading,retry);
  const current=channel==='live';
  return <>
    <div className="row spread">
      <strong className="truncate">{state?.session.name}</strong>
      <Badge tone={current?'good':'warn'} dot>
        {current?t('实时连接','Live'):channel==='reconnecting'?t('正在重连','Reconnecting'):t('正在连接','Connecting')}</Badge>
    </div>
    <Problem error={initial.error} retry={retry}/>
    {!state&&initial.loading&&<Busy/>}
    {state&&!state.queue.jobs.length&&<div className="card">
      <Empty title={t('开始一段新对话','Start a new chat')} detail={t('发送消息或运行示例。','Send a message or run a sample.')}/></div>}
    {state&&[...state.queue.jobs].reverse().map(job=>
      <SandboxTask key={job.taskId} job={job} run={state} scenario={scenario} refresh={reconcile} busy={busy} setBusy={setBusy}/>)}
  </>;
}

export default function SandboxPage() {
  const {t}=useLang(),{health}=useWorkspace();
  const demo=health.mode==='replay';
  const [history,showHistory]=useState(false);
  const scenario=useAbortableFetch<Scenario>('/demo-scenario');
  const {get,update}=useQueryState(),thread=get('thread');
  const [prompt,write]=useState(''),[files,attach]=useState<FileRef[]>([]);
  const [error,setError]=useState<unknown>(),[busy,setBusy]=useState(false),[revision,refresh]=useState(0);
  const picker=useRef<HTMLInputElement>(null);
  const sample=scenario.data;
  const hasSample=!!sample?.prompt;
  useEffect(()=>{write('');attach([]);setError(undefined);},[thread]);
  async function act(run:()=>Promise<void>) {
    setBusy(true);setError(undefined);
    try {await run();} catch(e){setError(e);}finally{setBusy(false);}
  }
  async function create(name?:string) {
    const {id}=await api<SessionInfo>('/sessions',{body:{name:name?.slice(0,55)||t('演练 ','Session ')+new Date().toLocaleTimeString()}});
    update({thread:id});
    return id;
  }
  async function launch(example=false) {
    const text=example?sample!.prompt:prompt;
    const refs=example?await Promise.all(sample!.attachments.map(upload)):files;
    const id=thread||await create(text);
    await send(id,text,refs);
    write('');attach([]);refresh(n=>n+1);
  }
  async function add(file:File) {
    if(file.size>1024*1024)throw new ApiError('FILE_TOO_LARGE');
    const content=await file.text();
    const ref=await upload({content,path:'inputs/uploads/'+file.name,sha256:await sum(content)});
    attach(old=>old.some(current=>current.path===ref.path)?old:[...old,ref]);
  }
  return <div className={'page '+styles.page}>
    <div className="page-head wrap">
      <h1>{t('演练沙箱','Sandbox')}</h1>
      <div className={'row '+styles.switcher}>
        <button className="button" disabled={busy} onClick={()=>showHistory(true)}>
          <History size={15}/>{t('历史会话','Session history')}</button>
        <button className="button" disabled={busy} onClick={()=>act(async()=>{await create();})}>
          <Plus size={15}/>{t('新建会话','New session')}</button>
      </div>
    </div>
    {history&&<SessionHistory close={()=>showHistory(false)} choose={id=>{update({thread:id});showHistory(false);}}/>}
    <Problem error={scenario.error} retry={scenario.retry}/>
    <div className={styles.work}>
      <div className="column">
        {thread?<Run key={thread} thread={thread} scenario={sample} refresh={revision} busy={busy} setBusy={setBusy}/>:<div className="card">
          <Empty icon={<SquareTerminal size={25}/>} title={demo?t('用一次回放试走完整流程','Try a recorded workflow'):t('发送第一条消息','Send a message')}
            detail={demo?t('运行示例后，逐步确认 AI 的回复。最后校验文件并采纳，每一步都有独立链路。','Run the sample, confirm each step and verify the artifact before adopting it. Each step has its own trace.'):
              t('将使用当前配置的运行环境。','Uses the configured runtime.')}/>
        </div>}
      </div>
      <div className={'column '+styles.compose}>
        <form className="card pad column" onSubmit={e=>{e.preventDefault();void act(()=>launch());}}>
          <h3>{t('发送消息','Send a message')}</h3>
          <textarea aria-label={t('消息内容','Message')} rows={5} value={prompt} onChange={e=>write(e.target.value)}
            placeholder={demo?t('自定义请求需要有匹配的回放记录。','Custom requests need a matching recording.'):t('输入任务要求','Describe the task')}
            onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&prompt.trim()&&!busy){e.preventDefault();void act(()=>launch());}}}/>
          {files.map(file=><div key={file.path} className="row small"><span className="truncate grow">{file.path}</span>
            <IconButton label={t('移除附件','Remove file')} onClick={()=>attach(files.filter(f=>f!==file))}><X size={14}/></IconButton></div>)}
          <div className="row spread">
            <input ref={picker} type="file" accept=".md,.txt,.csv,.json" hidden onChange={e=>{
              const file=e.target.files?.[0];e.target.value='';if(file)void act(()=>add(file));
            }}/>
            <button type="button" className="button flat dense" disabled={files.length>=4||busy} onClick={()=>picker.current?.click()}>
              <Paperclip size={14}/>{t('添加附件','Attach')}</button>
            <button className="button" disabled={busy||!prompt.trim()}><Send size={14}/>{t('发送','Send')}</button>
          </div>
          <Problem error={error}/>
        </form>
        {hasSample&&<section className="card pad column">
          <div className="row spread"><h3>{t('知识库导入方案','Knowledge base import')}</h3>
            {demo&&<Badge tone="info">{t('免密钥回放','Keyless replay')}</Badge>}</div>
          <p className="small quiet">{sample.prompt}</p>
          {sample.attachments.map(f=><div key={f.path} className="row small"><Paperclip size={13}/>{f.path.split('/').at(-1)}</div>)}
          <button className="button primary" disabled={busy} onClick={()=>act(()=>launch(true))}>
            <Play size={14}/>{t('运行示例','Run sample')}</button>
          {demo&&<p className="small quiet">{t('使用预录输出，不计作真实模型评测。','Recorded output. Excluded from live evidence.')}</p>}
        </section>}
      </div>
    </div>
  </div>;
}
