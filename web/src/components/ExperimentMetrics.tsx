import type { CaseMetrics, Comparison, Experiment, TestResult } from '../lib/experiments';
import type { Translate } from '../lib/i18n';
import { duration, number, percent, useLang } from '../lib/i18n';
import { message } from '../lib/api';
import { Badge } from './Shared';
import styles from '../pages/Experiments.module.css';

export function bucketNames(t:Translate):Record<string,string>{
  return {all:t('全部','All'),regressed:t('仅退化','Regressions'),fixed:t('已修复','Fixed'),stillFailing:t('仍失败','Still failing'),
    highVariance:t('高方差','High variance'),disagreement:t('分歧项','Disagreements'),passing:t('均通过','Both pass'),
    inputChanged:t('输入不同','Inputs differ'),candidateOnly:t('仅候选','Candidate only'),baselineOnly:t('仅基线','Baseline only'),unknown:t('证据不足','Unknown')};
}
export function Outcome({bucket}:{bucket:string}) {
  const {t}=useLang();
  return <Badge tone={bucket==='regressed'?'bad':bucket==='fixed'?'good':bucket==='stillFailing'?'warn':'neutral'}>{bucketNames(t)[bucket]||bucket}</Badge>;
}
export function CaseStatus({item}:{item?:CaseMetrics|null}){
  const {t}=useLang();
  if(!item)return <span className="quiet">—</span>;
  if(item.passed===null)return <span className="small quiet">
    {item.planned!=null&&item.planned!==item.total?
      t('已记录 ','Recorded ')+item.total+t(' 次，计划 ',' trials, planned ')+item.planned+t(' 次',''):
      item.reasons?.length?message(item.reasons[0],t):'—'}
  </span>;
  return <div className="column">
    <span className={item.passed?'positive':'danger'}>
      {item.passed?t('通过','Pass'):t('失败','Fail')} · {item.successes} / {item.total}
    </span>
    {item.interval&&<span className="quiet tiny">95% {percent(item.interval.low)} – {percent(item.interval.high)}</span>}
  </div>;
}
function Evidence({test}:{test?:TestResult}){
  const {t}=useLang();
  if(!test)return null;
  const flag=test.status;
  return <div className="row wrap">
    <Badge tone={flag==='SIGNIFICANT'?'info':flag==='UNDERPOWERED'?'warn':'neutral'}>
      {flag==='SIGNIFICANT'?t('差异显著','Significant'):flag==='UNDERPOWERED'?t('样本不足','Too few pairs'):t('差异不显著','Inconclusive')}
    </Badge>
    <span className="tiny quiet">{test.pairs} {t('对','pairs')}</span>
  </div>;
}
type Metric='l1'|'passAtK'|'passHatK'|'p95Ms'|'tokens'|'cost';
function value(run:Experiment,key:Metric) {
  const s=run.pairedSummary??run.summary;
  if(key==='l1')return percent(s.l1?.rate);
  if(key==='p95Ms')return duration(s.p95Ms);
  if(key==='cost')return s.cost==null?'—':(s.currency||'')+' '+number(s.cost,6);
  if(key==='tokens')return number(s.tokens,1);
  return percent(s[key]);
}
function delta(key:Metric,v?:number|null) {
  if(v==null)return '—';
  const sign=v>0?'+':v<0?'−':'';
  return sign+(key==='p95Ms'?duration(Math.abs(v)):key==='cost'?number(Math.abs(v),6):
    key==='tokens'?number(Math.abs(v),1):number(Math.abs(v)*100,2)+' pp');
}
function Bootstrap({test,metric}:{test:TestResult;metric:Metric}){
  const {t}=useLang();
  if(test.delta==null)return <span className="small quiet">{t('缺少可比较的数据','No comparable data')}</span>;
  return <>
    <p>{t('配对差','Paired difference')} {delta(metric,test.delta)}</p>
    <p>Bootstrap 95% {test.low==null?'—':delta(metric,test.low)+' … '+delta(metric,test.high)}</p>
  </>;
}
export function Metrics({data}:{data:Comparison}) {
  const {t}=useLang();
  const {baseline:a,candidate:b,k,statistics:s}=data;
  const left=a.pairedSummary??a.summary,right=b.pairedSummary??b.summary;
  const keys:[Metric,string][]=[['l1',t('L1 通过率','L1 pass rate')],['passAtK','pass@'+k],['passHatK','pass^'+k],
    ['p95Ms',t('P95 耗时','P95 latency')],['tokens',t('词元与费用','Tokens and cost')]];
  return <div className={styles.metrics}>
    {keys.map(([key,title])=>{
      const stats=s[key],test=key==='l1'?s.binary:stats;
      return <section className={'card '+styles.metric} key={key}>
        <h4>{title}</h4>
        <div className={styles.kpi}><span>{value(a,key)}</span> → <b>{value(b,key)}</b></div>
        {key==='tokens'&&<small>{value(a,'cost')} → {value(b,'cost')}</small>}
        <Evidence test={test}/>
        {key==='l1'&&<small>McNemar · p {test.pValue==null?'—':test.pValue<0.0001?'< 0.0001':'= '+number(test.pValue,4)}</small>}
        <details data-testid={'stats-'+key}><summary>{t('统计依据','Statistics')}</summary>
          {key==='l1'&&<>
            <p>{t('全数通过的配对用例','Cases passing every trial')} · {test.discordant} {t('对不一致','discordant pairs')}</p>
            <p>Wilson 95% · {t('基线','Baseline')} {percent(left.l1?.low)} … {percent(left.l1?.high)}</p>
            <p>Wilson 95% · {t('候选','Candidate')} {percent(right.l1?.low)} … {percent(right.l1?.high)}</p>
          </>}
          {key==='passAtK'&&<p>{t('抽取 k 次至少一次通过的概率。','Chance of at least one pass in k draws.')}</p>}
          {key==='passHatK'&&<p>{t('抽取 k 次全部通过的概率。','Chance of passing all k draws.')}</p>}
          {key==='p95Ms'&&<p>{t('按每条用例的平均耗时计算分位数。','Percentile of per-case mean durations.')}</p>}
          <Bootstrap test={stats} metric={key}/>
          {key==='tokens'&&<><p>{t('同币种费用','Same-currency cost')}</p><Evidence test={s.cost}/><Bootstrap test={s.cost} metric="cost"/></>}
        </details>
      </section>;
    })}
  </div>;
}
