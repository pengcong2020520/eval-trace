import { ArrowLeftRight, ChevronRight } from 'lucide-react';
import type { Comparison, Experiment, Runs } from '../lib/experiments';
import { useAbortableFetch } from '../lib/hooks';
import { message } from '../lib/api';
import { dateTime, duration, number, shortId, useLang } from '../lib/i18n';
import { useQueryState } from '../lib/router';
import { EvidenceBadge } from './Identity';
import { Badge, Busy, Empty, IconButton, Pager, Problem } from './Shared';
import { bucketNames, CaseStatus, Metrics, Outcome } from './ExperimentMetrics';
import ComparisonDrawer from './ComparisonDrawer';
import styles from '../pages/Experiments.module.css';

export default function ExperimentCompare({runs,create,importReport}:{runs:Runs;create:()=>void;importReport:()=>void}){
  const {t}=useLang(),{get,update}=useQueryState();
  function label(run:Experiment) {
    const version=run.agentVersion==='baseline'?t('基线','baseline'):run.agentVersion==='candidate'?
      t('候选','candidate'):run.agentVersion;
    return [run.name,version,dateTime(run.createdMs)].filter(Boolean).join(' · ');
  }
  const completed=runs.items.filter(i=>i.status==='completed');
  const first=completed[0],lastGroup=first?.config.groupId;
  const left=lastGroup&&completed.find(m=>m.config.groupId===lastGroup&&m.config.arm==='baseline');
  const right=lastGroup&&completed.find(m=>m.config.groupId===lastGroup&&m.config.arm==='candidate');
  const pair={baseline:get('baseline')||left&&left.id||completed[1]?.id||'',candidate:get('candidate')||right&&right.id||first?.id||''};
  const valid=!!pair.baseline&&!!pair.candidate&&pair.baseline!==pair.candidate;
  const bucket=get('bucket')||'all',item=get('item'),k=get('k');
  const params=new URLSearchParams({...pair,bucket,limit:'40',offset:get('offset')||'0'});
  if(k)params.set('k',k);
  const {data,loading,error,retry}=useAbortableFetch<Comparison>(valid?'/api/v1/experiments/compare?'+params:null);
  const issues:Record<string,string>={
    DATASET_CHANGED:t('评测集有改动。','Dataset changed.'),REPEAT_COUNT_CHANGED:t('两版采样次数不同。','Repeat counts differ.'),
    PROVENANCE_MISMATCH:t('证据来源不同。','Evidence sources differ.'),
    UNPAIRED_ITEMS_EXCLUDED:message('UNPAIRED_ITEMS_EXCLUDED',t),
  };
  const names=bucketNames(t);
  const entries=['all','regressed','fixed','stillFailing','highVariance','disagreement',
    ...['passing','baselineOnly','candidateOnly','inputChanged','unknown'].filter(s=>data?.buckets[s])];
  function choose(a:string,b:string) {
    update({baseline:a,candidate:b,bucket:null,item:null,offset:null,k:null});
  }
  function select(side:'baseline'|'candidate',title:string) {
    const current=pair[side];
    return <label className="field">{title}
      <select value={current} onChange={e=>side==='baseline'?choose(e.target.value,pair.candidate):choose(pair.baseline,e.target.value)}>
        {!current&&<option value="">{t('请选择','Choose')}</option>}
        {current&&!completed.some(item=>item.id===current)&&<option value={current}>{data?label(data[side]):shortId(current)}</option>}
        {completed.map(e=><option key={e.id} value={e.id}>{label(e)}</option>)}
      </select>
    </label>;
  }
  if(completed.length<2&&!valid)return <div className="card">
    <Empty title={t('还需要两条可对比的实验记录','Choose two completed runs')}
      detail={t('在同一评测集快照上运行两个版本，或导入包含基线和候选的报告。','Run two versions on one snapshot or import a report with both arms.')}>
      <button className="button primary" onClick={create}>{t('选择版本运行','Run a snapshot')}</button>
      <button className="button" onClick={importReport}>{t('上传一对报告','Import a pair')}</button>
      {!!completed.length&&<button className="link" onClick={()=>update({tab:'runs'})}>{t('查看已有记录','View runs')}</button>}
    </Empty>
  </div>;
  return <div className="column">
    <div className={'card '+styles.selector}>
      {select('baseline',t('基线','Baseline'))}
      <IconButton label={t('交换版本','Swap versions')} onClick={()=>choose(pair.candidate,pair.baseline)}><ArrowLeftRight size={16}/></IconButton>
      {select('candidate',t('候选','Candidate'))}
      <label className="field">k<select disabled={!data} value={data?.k||1}
        onChange={e=>update({...pair,k:e.target.value,offset:null,item:null})}>
        {Array.from({length:Math.min(data?.baseline.repeatK||1,data?.candidate.repeatK||1)},(_,i)=><option key={i}>{i+1}</option>)}
      </select></label>
    </div>
    {!valid&&<p className="small danger">{t('请选择不同的实验记录。','Choose different experiments.')}</p>}
    <Problem error={error} retry={retry}/>
    {loading&&!data&&<Busy/>}
    {data&&<>
      <div className="row wrap small quiet">
        <EvidenceBadge source={data.baseline.provenance}/>→<EvidenceBadge source={data.candidate.provenance}/>
        <EvidenceBadge source={data.admission}/>
        <span>{t('配对用例','Paired cases')} {number(data.statistics.binary.pairs)} / {number(data.buckets.all)}</span>
        <span>{t('指标和检验只使用有效配对。','Metrics and tests use eligible pairs only.')}</span>
      </div>
      {data.warnings.length>0&&<div className={styles.warning}>{data.warnings.filter(code=>issues[code]).map(code=><span key={code}>{issues[code]}</span>)}</div>}
      <Metrics data={data}/>
      <section className={'card '+styles.matrix}>
        <div className={styles.buckets}>
          {entries.map(key=><button key={key} className={'button dense '+(key===bucket?'active':'flat')} aria-pressed={key===bucket}
            onClick={()=>update({...pair,bucket:key,item:null,offset:null})}>{names[key]} <b>{data.buckets[key]||0}</b></button>)}
        </div>
        {data.items.length>0?<div className="table-wrap">
          <table><thead><tr>
            {[t('用例','Case'),t('变化','Change'),t('基线','Baseline'),t('候选','Candidate'),t('平均耗时','Mean latency'),t('详情','Detail')].map(title=><th key={title}>{title}</th>)}
          </tr></thead><tbody>
            {data.items.map(c=><tr key={c.id} className="interactive" onClick={()=>update({...pair,item:c.id})}>
              <td><button className="link break">{c.after?.title||c.before?.title||c.id}</button>
                <div className="small quiet break">{c.id}</div></td>
              <td><div className="row wrap"><Outcome bucket={c.bucket}/>{c.highVariance&&<Badge tone="purple">{names.highVariance}</Badge>}
                {c.disagreement&&<Badge tone="warn">{names.disagreement}</Badge>}</div>
                {c.bucket==='unknown'&&c.reasons?.length>0&&<div className="small quiet">{message(c.reasons[0],t)}</div>}</td>
              <td><CaseStatus item={c.before}/></td><td><CaseStatus item={c.after}/></td>
              <td>{duration(c.before?.elapsedMs)} → {duration(c.after?.elapsedMs)}</td><td><ChevronRight size={15}/></td>
            </tr>)}
          </tbody></table>
        </div>:<Empty title={t('这个分类没有用例','No cases in this bucket')}/>}
        <Pager {...data} change={offset=>update({...pair,offset,item:null})}/>
      </section>
      {item&&<ComparisonDrawer key={item} pair={pair} itemKey={item} close={()=>update({item:null})}/>}
    </>}
  </div>;
}
