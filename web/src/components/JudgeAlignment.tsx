import { useState } from 'react';
import { ArrowUpRight, FileUp, Pencil, Play, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, message } from '../lib/api';
import { useToast } from '../lib/context';
import { useAbortableFetch, useActiveJobPolling } from '../lib/hooks';
import { dateTime, useLang } from '../lib/i18n';
import { evaluatorPath } from '../lib/review';
import type { Evaluators,EvaluatorDetail,Publication,Report } from '../lib/review';
import { go, useQueryState } from '../lib/router';
import { Badge, Busy, Empty, IconButton, Problem } from './Shared';
import CalibrationDialog from './CalibrationDialog';
import RubricDialog from './RubricDialog';
import CalibrationMatrix from './CalibrationMatrix';
import styles from './JudgeAlignment.module.css';

export default function JudgeAlignment(){
  const {t}=useLang(),toast=useToast(),{get,update}=useQueryState();
  const [dialog,open]=useState<'new'|'edit'|'import'|'run'|null>(null);
  const [pending,setPending]=useState(false),[error,setError]=useState<unknown>();
  const list=useAbortableFetch<Evaluators>(evaluatorPath);
  const state=list.data;
  const entry=state?.items.find(i=>i.id===get('judge'))??state?.items[0];
  const path=entry?evaluatorPath+'/'+entry.id:null;
  const detail=useAbortableFetch<EvaluatorDetail>(path);
  const item=detail.data;
  const chosen=item?.calibrations.find(c=>c.id===get('report'))??item?.calibrations[0];
  const result=useAbortableFetch<Report>(chosen?path+'/calibrations/'+chosen.id:null);
  const report=result.data,task=item?.task,busy=state?.busy||task?.status==='running';
  function refresh(){list.retry();detail.retry();}
  useActiveJobPolling(!!busy&&!list.loading&&!detail.loading,refresh);
  function select(judge:string,report?:string){
    update({judge,report},true);setError(undefined);open(null);
  }
  async function publish(){
    if(!item||!report||pending)return;
    setError(undefined);setPending(true);
    try {
      const pub=await api<Publication>(path+'/publish',{body:{revision:item.revision,calibrationId:report.id}});
      refresh();
      if(pub.available)toast(t('已发布裁判。L2 的人工校准条件已满足。','Judge published. L2 calibration requirement met.'));
      else setError(pub.reasonCodes[0]);
    }catch(e){setError(e);}finally{setPending(false);}
  }
  if(!state)return list.error?<Problem error={list.error} retry={list.retry}/>:<Busy/>;
  const published=!!report&&state.publication.available&&state.publication.id===report.id;
  const stale=report?.revision!==item?.revision;
  return <>
    <Problem error={list.error||detail.error||result.error||error} retry={()=>{refresh();result.retry();}}/>
    <div className={'card pad column '+styles.controls}>
      <div className="row spread wrap">
        <div className="row grow">
          {entry?<select aria-label={t('选择裁判','Select judge')} value={entry.id} onChange={e=>select(e.target.value)}>
            {state.items.map(i=><option key={i.id} value={i.id}>{i.name} · v{i.revision}</option>)}
          </select>:<h2>{t('裁判校准','Judge alignment')}</h2>}
          <IconButton label={t('刷新裁判','Refresh judges')} onClick={refresh}><RefreshCw size={15}/></IconButton>
        </div>
        <div className="actions">
          <button className="button" disabled={!!entry&&!item} onClick={()=>open('import')}><FileUp size={14}/>{t('导入结果','Import results')}</button>
          <button className="button" onClick={()=>open('new')}><Plus size={14}/>{t('新建裁判','New judge')}</button>
          {item&&<button className="button primary" disabled={!state.configured||busy} onClick={()=>open('run')}>
            <Play size={14}/>{t('服务端重评','Re-evaluate on server')}</button>}
        </div>
      </div>
      {detail.loading&&!item&&<Busy/>}
      {item&&<div className={styles.rubric}>
        <details key={item.id}>
          <summary>{t('评分标准','Rubric')} · v{item.revision} · {item.config.fewShotIds.length} {t('条示例',item.config.fewShotIds.length===1?'example':'examples')}</summary>
          <p>{item.rubric}</p>
        </details>
        <button className="link" disabled={busy} onClick={()=>open('edit')}><Pencil size={14}/>{t('编辑评分标准','Edit rubric')}</button>
      </div>}
      <div className="row spread wrap">
        <div className="row wrap">
          <Badge dot tone={state.publication.available?'good':'warn'}>{state.publication.available?
            t('L2 人工校准已通过','L2 calibration cleared'):t('L2 等待校准','L2 calibration pending')}</Badge>
          <span className="small quiet">{state.publication.available?
            state.items.find(i=>i.id===state.publication.evaluatorId)?.name:
            state.configured?t('达标后可发布裁判','Publish after the checks pass'):message('JUDGE_NOT_CONFIGURED',t)}</span>
        </div>
        <button className="link" onClick={()=>go('experiments',{tab:'gates'})}>{t('查看门禁','View gates')}<ArrowUpRight size={14}/></button>
      </div>
      {!state.configured&&<details className="small quiet break">
        <summary>{t('查看缺少的服务端配置','Missing server configuration')}</summary>
        <p>{state.missing.join(' · ')}</p>
      </details>}
      {busy&&<div className="row wrap" role="status">
        <b>{t('裁判重评中','Evaluation running')}</b>
        {task?.status==='running'&&<><progress max={task.total} value={task.completed}/>{task.completed} / {task.total}</>}
      </div>}
      {task?.status==='failed'&&<Problem error={task.reasonCode||'CALIBRATION_FAILED'}/>}
    </div>
    {item&&chosen&&<div className={'row wrap spread '+styles.history}>
      <div className="row grow">
        <span className="small quiet">{t('校准记录','History')}</span>
        <select aria-label={t('校准记录','Calibration history')} value={chosen.id} onChange={e=>select(item.id,e.target.value)}>
          {item.calibrations.map(r=><option key={r.id} value={r.id}>v{r.revision} · {dateTime(r.createdMs)} · {r.tp+r.tn+r.fp+r.fn} {t('条','items')}</option>)}
        </select>
      </div>
      <button className="button primary" onClick={publish}
        disabled={published||!report?.passed||stale||pending||busy||!state.configured}>
        <ShieldCheck size={15}/>{published?t('当前已发布','Published judge'):t('发布裁判','Publish judge')}</button>
    </div>}
    {result.loading&&!report&&<Busy/>}
    {report&&<CalibrationMatrix report={report} key={report.id} stale={stale} published={published}/>}
    {!chosen&&!detail.loading&&!detail.error&&<section className="card">
      <Empty title={item?t('还没有校准结果','No calibration results yet'):t('从一条清晰的评分标准开始','Start with a clear rubric')}
        detail={item?t('冻结已复核的样本，选择测试集重评。也可以导入逐条判断查看分歧。','Freeze reviewed answers and re-evaluate the Test split, or import decisions to inspect disagreements.'):
          t('写下哪些回答应该通过，再用已有标注检查裁判是否判断一致。','Describe passing answers, then compare judge decisions with human labels.')}>
        <button className="button" onClick={()=>item?go('datasets',{kind:'calibration'}):open('new')}>
          {item?t('查看校准集','View calibration sets'):t('编写评分标准','Write rubric')} <ArrowUpRight size={14}/></button>
      </Empty>
    </section>}
    {(dialog==='new'||dialog==='edit')&&<RubricDialog item={dialog==='edit'?item:undefined} close={()=>open(null)}
      saved={row=>{select(row.id);refresh();toast(t('评分标准已保存','Rubric saved'));}}/>}
    {(dialog==='run'||dialog==='import')&&<CalibrationDialog state={state} item={item} importing={dialog==='import'} close={()=>open(null)}
      complete={(id,reportId)=>{select(id,reportId);refresh();toast(reportId?t('已导入诊断结果','Diagnostic report imported'):t('已开始服务端重评','Server evaluation started'));}}/>}
  </>;
}
