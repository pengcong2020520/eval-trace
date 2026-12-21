import { useState } from 'react';
import { FileUp, Play, RefreshCw } from 'lucide-react';
import type { Experiment, Runs } from '../lib/experiments';
import { isActive } from '../lib/experiments';
import { useActiveJobPolling, useAbortableFetch } from '../lib/hooks';
import { useLang } from '../lib/i18n';
import { go, useQueryState } from '../lib/router';
import { useToast } from '../lib/context';
import { Busy, IconButton, Problem, Tabs } from '../components/Shared';
import ExperimentDialog from '../components/ExperimentDialog';
import ExperimentCompare from '../components/ExperimentCompare';
import ExperimentRuns from '../components/ExperimentRuns';
import ExperimentGates from '../components/ExperimentGates';

export default function ExperimentsPage() {
  const {t}=useLang(),toast=useToast(),{get,update}=useQueryState();
  const tab=['runs','gates'].includes(get('tab'))?get('tab'):'compare';
  const [stamp,reload]=useState(0);
  const runs=useAbortableFetch<Runs>('/api/v1/experiments?'+new URLSearchParams({
    limit:tab==='runs'?'30':'200',offset:tab==='runs'?get('offset')||'0':'0',
  }));
  const active=!!runs.data?.items.some(run=>isActive(run.status))||!!runs.data?.busy;
  useActiveJobPolling(active&&!runs.loading,runs.retry);
  function close(){update({create:null,dataset:null,version:null},true);}
  function create(){update({create:1});}
  function importReport(){update({create:'import'});}
  function complete(result:Experiment|{baseline:Experiment;candidate:Experiment}){
    runs.retry();
    if('baseline' in result){
      go('experiments',{tab:'compare',baseline:result.baseline.id,candidate:result.candidate.id},true);
      toast(t('已导入两份报告','Imported both reports'));
    }else{
      go('experiments',{tab:'runs',run:result.id},true);
      toast(isActive(result.status)?t('实验已开始','Run started'):t('报告已导入','Report imported'));
    }
  }
  return <div className="page">
    <div className="page-head wrap">
      <h1>{t('实验对比','Experiments')}</h1>
      <div className="actions">
        <IconButton label={t('刷新','Refresh')} onClick={()=>{runs.retry();reload(n=>n+1);}}><RefreshCw size={15}/></IconButton>
        <button className="button" onClick={importReport}><FileUp size={14}/>{t('导入报告','Import report')}</button>
        <button className="button primary" disabled={runs.data?.busy} onClick={create}><Play size={14}/>{t('运行实验','Run experiment')}</button>
      </div>
    </div>
    <Tabs current={tab} choose={id=>go('experiments',{tab:id,baseline:get('baseline'),candidate:get('candidate')})}
      items={[[ 'compare',t('版本对比','Compare')],['runs',t('实验记录','Runs')],['gates',t('质量门禁与 Pareto','Gates & Pareto')]]}/>
    <Problem error={runs.error} retry={runs.retry}/>
    {runs.loading&&!runs.data&&<Busy/>}
    {runs.data&&(tab==='compare'?<ExperimentCompare key={stamp} runs={runs.data} create={create} importReport={importReport}/>:
      tab==='runs'?<ExperimentRuns runs={runs.data} create={create}/>:<ExperimentGates key={stamp} refresh={runs.retry}/>)}
    {runs.data&&get('create')&&<ExperimentDialog close={close} runs={runs.data} version={get('version')} dataset={get('dataset')}
      importing={get('create')==='import'} complete={complete}/>}
  </div>;
}
