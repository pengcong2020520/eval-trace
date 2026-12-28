import { useEffect, useMemo, useRef } from 'react';
import { ArrowLeft, ArrowUpRight, RefreshCw } from 'lucide-react';
import { useAbortableFetch } from '../lib/hooks';
import { go, href, useQueryState } from '../lib/router';
import { duration, useLang } from '../lib/i18n';
import type { Trace } from '../lib/types';
import { label, rate, repeated, findings } from '../lib/diagnosis';
import type { Investigations, Session, Turn, Verdict } from '../lib/diagnosis';
import { Badge, Busy, Empty, IconButton, Problem } from '../components/Shared';
import TraceDiagnosis from '../components/TraceDiagnosis';
import { TraceQuality } from '../components/TraceQuality';
import styles from './DiagnosisPage.module.css';

const distinct=(values:string[])=>[...new Set(values)];
function Status({value,prefix=''}:{value:Verdict;prefix?:string}) {
  const {t}=useLang();
  return <Badge tone={value==='passed'?'good':value==='failed'?'bad':'neutral'}>{prefix}{label(value,t)}</Badge>;
}
const managed=(rows:Session[])=>rows.length>0&&rows.every(s=>s.planId);
const primary=(rows:Session[])=>rate(rows,managed(rows)?'joint':'business');

function Metrics({sessions,cohorts,topic,filter}:{sessions:Session[];cohorts:string[];topic:string;filter:(k:string)=>void}) {
  const {t}=useLang();
  const topics=distinct(sessions.filter(s=>s.eligible).map(s=>s.topic));
  const groups=cohorts.map(name=>{
    const all=sessions.filter(s=>s.cohort===name&&(!topic||s.topic===topic));
    const eligible=all.filter(s=>s.eligible);
    const failed=eligible.filter(s=>s.business==='failed');
    const located=failed.filter(s=>findings(s).some(f=>f.kind==='business'&&!!f.spanId&&['observed','reproduced'].includes(f.level)));
    const joint=repeated(all,'joint'),consistent=repeated(eligible,'business');
    const b=primary(eligible),l1=rate(all,'l1'),l2=rate(all,'l2');
    return {name,b,l1,l2,all,eligible,failed,located,joint,consistent};
  });
  const experiments=sessions.filter(s=>!topic||s.topic===topic).flatMap(s=>s.requests.flatMap(r=>r.contrasts??[]));
  const usable=experiments.filter(x=>x.outcome!=='unverified');
  return <section className={'card '+styles.summary}>
    <div className={styles.rollup}>
      {groups.map(({name,b,l1,l2,all,failed,located,joint,consistent})=><div key={name}>
        <div className="row wrap">
          <Badge tone={name==='candidate'?'teal':'neutral'}>{label(name,t)}</Badge>
          <strong>{topic||t('同类型问题','In-scope questions')} · {managed(all)?t('L1 与 L2 同时通过','L1 and L2 passed'):t('答对率','Correct')}</strong>
          <span className="small quiet">{all.length} {t('场','sessions')}</span>
        </div>
        <div className={styles.score}><b>{b.percent}</b> {b.passed} / {b.total}
          {b.unknown>0&&<span>{t('其中待核验','unverified')} {b.unknown}</span>}</div>
        <div className={styles.rates}>
          {managed(all)?<>
            <div><span>{t('三层已评的请求','Fully measured requests')}</span>
              <b>{all.flatMap(s=>s.requests).filter(r=>r.l3&&r.l3!=='unknown'&&r.trialResult!=='unknown').length} / {all.flatMap(s=>s.requests).length}</b></div>
            <div><span>{t('L3 待核验场景','Pending scenarios')}</span>
              <b>{distinct(all.filter(s=>s.requests.some(r=>r.l3==='unknown')).map(s=>s.caseId)).length}</b></div>
          </>:<>
          <div><span>{t('问题定位到节点','Located failures')}</span><b>{located.length} / {failed.length}</b></div>
          <div><span>{consistent.total&&new Set(all.map(s=>s.repeat)).size===1
            ?t(all[0].repeat+' 次全对',all[0].repeat+'/'+all[0].repeat+' correct')
            :t('全部轮次答对','All trials correct')}</span><b>{consistent.passed} / {consistent.total}</b></div>
          </>}
          <div><span>{t('执行异常','Execution errors')}</span><b>{all.filter(s=>s.execution==='error').length}</b></div>
        </div>
        <div className={styles.gates}>
          <span>L1 {t('规则','Rules')} {l1.passed}/{l1.total}</span>
          <span>L2 {t('裁判','Judge')} {l2.passed}/{l2.total} {l2.unknown>0&&t('缺评 ','Unknown ')+l2.unknown}</span>
          <span>L3 {t('稳定','Stable')} {joint.passed}/{joint.total}</span>
        </div>
      </div>)}
    </div>
    {experiments.length>0&&<details className={styles.topics}>
      <summary>{t('另做的生成节点复验','Separate generation studies')} · {usable.length}/{experiments.length} {t('组通过配对校验','pairs linked')}</summary>
      <p>{t('只计入复验节点，不计入会话答对率。拦截和检查未过分开统计。不同指标的复验不合并计算效果。','Excluded from session scores. Vetoes and failed checks remain distinct. These counts do not estimate pooled effects.')}</p>
      {(['before','after'] as const).map(key=><p key={key}>
        <strong>{key==='before'?t('原条件','Control'):t('变更组','Variant')}</strong>
        {(['passed','failed','blocked'] as const).map(v=><span key={v}> · {label(v,t)} {usable.filter(x=>x[key]===v).length}</span>)}
      </p>)}
    </details>}
    <details className={styles.topics}>
      <summary>{t('分题型看答对率和统计口径','Correctness by topic and metric definitions')}</summary>
      {sessions.some(s=>s.planId)&&<p>{t('自动试验按已记录会话统计。每轮规则和本机裁判都通过，才计一次通过。结果仅供诊断，业务答对率需要独立标注。',
        'For recorded trial sessions, every turn must pass both rules and the local judge. This diagnostic rate does not establish answer accuracy.')}</p>}
      <p>{t('每场按该题的全部业务条件判断。分母含执行失败和待核验，排除无关请求。定位仅计算有直接观测或局部复现的业务问题，不含假设和检索信号。','A session must pass all answer checks. Errors and unknowns stay in the denominator. Out-of-scope sessions are excluded. Located failures require observed or locally reproduced business evidence.')}</p>
      <p>{t('L1、L2 覆盖当前题型的全部会话。L3 按每个案例的计划轮次统计，要求同一版本每轮同时通过 L1 和 L2。全部轮次答对只看业务条件。缺轮或混用版本的组不计入这两项。结果仅供诊断。','L3 requires both gates on every scheduled trial of one revision. All trials correct counts business checks separately. Incomplete and mixed revisions are excluded from both repeat metrics. Diagnostic only.')}</p>
      {topics.map(k=><button key={k} onClick={()=>filter(k)} aria-pressed={topic===k}>
        <strong>{k}</strong>
        {cohorts.map(name=>{
          const scoped=sessions.filter(s=>s.cohort===name&&s.eligible&&s.topic===k),val=primary(scoped);
          return <span key={name}>{label(name,t)} {managed(scoped)&&'L1 + L2 '}{val.percent} · {val.passed}/{val.total}</span>;
        })}
      </button>)}
    </details>
  </section>;
}

function Conversation({session,cohort,active,choose}:{session?:Session;cohort:string;active:string;choose:(r:Turn)=>void}) {
  const {t}=useLang();
  return <section className={'card '+styles.thread} aria-label={label(cohort,t)}>
    <header>
      <div className="row wrap"><h3>{label(cohort,t)}</h3>
        {session&&(session.planId?<Status prefix="L1 + L2 " value={session.joint}/>:<Status prefix={t('业务 ','Answer ')} value={session.business}/>)}</div>
      {session&&<div className="tiny quiet">{session.agentVersion} {session.origin==='reconstructed'?t('历史重建','Reconstructed'):
        session.origin==='observed'?t('本轮采集','Observed'):''} · {session.requests.length}/{session.total} {t('次请求','requests')}</div>}
    </header>
    {!session?<p className="quiet">{t('这一组没有对应记录。','No matching session in this cohort.')}</p>:
      session.requests.map(r=><button className={styles.turn} key={r.traceId} onClick={()=>choose(r)}
        data-request={r.traceId} aria-pressed={r.traceId===active}>
        <span className={styles.turnHeader}>
          <span>#{r.position} · {duration(r.elapsedMs)}</span>
          {r.execution==='error'?<Badge tone="bad">{t('执行异常','Error')}</Badge>:
            r.trialResult?<Status prefix="L1 + L2 " value={r.trialResult}/>:
              r.business!=='unknown'||r.checks?<Status value={r.business}/>:null}
        </span>
        {r.trigger==='user'?<span className={styles.user}>
          <b>{t('用户','User')}</b><span>{r.input}</span></span>:
          <span className={styles.notice}>{label(r.trigger,t)} · {r.input||t('自动触发','Automatic trigger')}</span>}
        {r.output?<span className={styles.ai}><b>AI</b><span>{r.output}</span></span>:
          <span className={styles.notice}>{r.execution==='error'?t('执行失败，未收到有效答复','Failed without a valid reply'):label(r.impact,t)}</span>}
        {r.findings.map((item,i)=><span className={styles.flag} data-kind={item.kind} key={i}>
          {label(item.level,t)} · {label(item.code,t)}</span>)}
        {r.matched&&<span className={styles.flag}>{t('同输入不同结果','Same inputs, different results')}</span>}
        {!!r.contrasts?.length&&<span className={styles.flag} data-kind="signal">{t('含生成节点配对复验','Includes paired model calls')}</span>}
        <span className={styles.drill}>{t('查看这一轮的证据','Inspect this request')} ↘</span>
      </button>)}
  </section>;
}

function Inspector({id,session,other,open}:{id:string;session:Session;other?:Turn;open:(turn:Turn,trial:number)=>void}) {
  const {t}=useLang();
  const {data:trace,error,retry}=useAbortableFetch<Trace>('/api/v1/traces/'+encodeURIComponent(id));
  if(error)return <Problem error={error} retry={retry}/>;
  if(!trace)return <Busy/>;
  const turn=session.requests.find(r=>r.traceId===id)!;
  return <div className={'card '+styles.evidence}>
    <div className={styles.head}><strong>{trace.name}</strong>
      <a className="link" href={href('traces',{trace:id,wide:1})}>{t('完整链路与标注','Full trace and review')} <ArrowUpRight size={14}/></a>
    </div>
    <div className={styles.reminder}>
      <Badge tone="teal">{label(session.cohort,t)} · {t('第 '+session.trial+' 次','Trial '+session.trial)}</Badge>
      <b>{label(turn.trigger,t)}</b> {turn.input||t('自动触发','Automatic trigger')}
      <span>{trace.evaluation?t('以下三层对应本轮请求','Layers below evaluate this request'):t('以下三层按整场会话评估','Layers below evaluate the session')}</span>
    </div>
    {turn.matched&&other&&<div className={styles.sibling}>
      <div className="row spread wrap">
        <strong>{t('同输入不同结果','Same inputs, different results')} · {turn.matched.count} {t('次','runs')}</strong>
        <button className="link" onClick={()=>open(other,turn.matched!.trial)}>{t('查看第 '+turn.matched.trial+' 次','See trial '+turn.matched.trial)} <span aria-hidden="true">↗</span></button>
      </div>
      <p className="small quiet">{t('生成输入、模型配置和本地拼接均匹配，生成正文与业务判分不同。请核对语义和判定规则。','The recorded input, model configuration and local wrapper match. Generated text and check outcomes differ. Review wording and the evaluator.')}</p>
      {[turn,other].map((r,i)=><div key={r.traceId}>
        <Status value={r.business} prefix={t('第 '+(i?turn.matched!.trial:session.trial)+' 次 · ','Trial '+(i?turn.matched!.trial:session.trial)+' · ')}/>
        <p>{r.output}</p>
      </div>)}
    </div>}
    <TraceQuality trace={trace}/>
    <TraceDiagnosis trace={trace} select={span=>go('traces',{trace:id,span,wide:1,tab:'path'})}/>
  </div>;
}

export default function DiagnosisPage() {
  const {t}=useLang(), {get,update}=useQueryState();
  const focus=useRef<HTMLDivElement>(null),list=useRef<HTMLElement>(null),top=useRef<HTMLDivElement>(null);
  const dataset=get('dataset'), query=get('search').trim().toLowerCase(), topic=get('topic'), code=get('issue');
  const {data,error,loading,retry}=useAbortableFetch<Investigations>('/api/v1/diagnostics'+
    (dataset?'?dataset='+encodeURIComponent(dataset):''));
  const sessions=data?.sessions??[];
  const byCase=useMemo(()=>{
    const map=new Map<string,Session[]>();
    for(const s of sessions) {
      if(!map.has(s.caseId))map.set(s.caseId,[]);
      map.get(s.caseId)!.push(s);
    }
    return map;
  },[sessions]);
  const cohorts=distinct(sessions.map(s=>s.cohort));
  const options=distinct(sessions.flatMap(s=>findings(s).map(f=>f.code)));
  const matchesTurn=(r:Turn)=>code==='matched'?!!r.matched:code==='paired'?!!r.contrasts?.length:r.findings.some(f=>f.code===code);
  const matches=(s:Session)=>(!topic||s.topic===topic)&&(!code||
    (code==='failed'?s.business==='failed':code==='miss'?s.business==='failed'&&s.joint==='passed':s.requests.some(matchesTurn)));
  const visible=[...byCase].filter(([key,rows])=>rows.some(s=>matches(s)&&(!query||
    [key,s.topic,s.channel,...s.requests.flatMap(r=>[r.input,r.output])].join(' ').toLowerCase().includes(query))));
  const entry=visible.find(([k])=>k===get('case'))??visible[0];
  const chosen=entry?.[1]??[];
  const trials=[...new Set(chosen.map(s=>s.trial))].sort((a,b)=>a-b);
  const preferred=chosen.filter(matches).sort((a,b)=>a.trial-b.trial||(b.requests[0]?.startMs??0)-(a.requests[0]?.startMs??0));
  const trial=trials.includes(Number(get('trial')))?Number(get('trial')):
    (code?preferred[0]?.trial:preferred.find(s=>s.business==='failed')?.trial)??trials[0];
  const pair=chosen.filter(s=>s.trial===trial);
  const arm=pair.find(s=>s.cohort===get('cohort'))??preferred.find(s=>s.trial===trial)??pair.find(matches)??pair[0];
  const active=pair.flatMap(s=>s.requests).find(r=>r.traceId===get('request'))?.traceId??
    arm?.requests.find(matchesTurn)?.traceId??arm?.focus;
  const selected=pair.find(s=>s.requests.some(r=>r.traceId===active));
  const comparison=selected?.requests.find(r=>r.traceId===active)?.matched;
  const other=comparison&&chosen.flatMap(s=>s.requests).find(r=>r.traceId===comparison.otherTraceId);
  useEffect(()=>{
    const box=list.current,child=box?.querySelector<HTMLElement>('[aria-current=true]');
    if (!box||!child) return;
    const rect=child.getBoundingClientRect(),frame=box.getBoundingClientRect();
    if (rect.left<frame.left||rect.right>frame.right) box.scrollLeft+=rect.left-frame.left-5;
    if (rect.top<frame.top||rect.bottom>frame.bottom) box.scrollTop+=rect.top-frame.top-5;
  },[entry?.[0],query,topic,code]);
  const clear={trial:null,request:null,cohort:null};
  function filter(topic:string) {update({topic,case:null,...clear});}
  function choose(r:Turn) {
    update({case:entry[0],trial,request:r.traceId,cohort:pair.find(s=>s.requests.includes(r))?.cohort});
    focus.current?.scrollIntoView({block:'start'});
    focus.current?.focus({preventScroll:true});
  }
  return <div className={'page '+styles.page}>
    <div className="page-head">
      <div className="page-title"><IconButton label={t('返回链路','Back to traces')} onClick={()=>go('traces')}><ArrowLeft size={16}/></IconButton>
        <h1>{t('根因分析','Root cause analysis')}</h1></div>
      <div className={'actions '+styles.datasets}>
        {!!data?.datasets.length&&<select value={data.selected} aria-label={t('评测批次','Series')}
          onChange={e=>go('traces',{mode:'diagnosis',dataset:e.target.value})}>
          {data.datasets.map(d=><option key={d.id} value={d.id}>{d.series} · {d.source} · {d.requests} {t('次请求','requests')} · {d.id.slice(0,6)}</option>)}
        </select>}
        <IconButton label={t('刷新诊断','Refresh analysis')} onClick={retry} disabled={loading}><RefreshCw size={16}/></IconButton>
      </div>
    </div>
    <Problem error={error} retry={retry}/>
    {loading&&!data&&<Busy/>}
    {data?.partial&&<p className="small quiet">{t('批次选择器只列出最近的记录。','Only recent series are listed.')}</p>}
    {data&&!sessions.length&&<Empty title={t('还没有可对比的会话','No comparable sessions')}
      detail={t('请用请求级 Trace 上报评测批次、案例、组别和重复轮次。普通链路仍可在观测页查看。','Send a request trace with series, case, cohort and trial metadata. Other traces remain in the trace explorer.')}>
      <button className="button" onClick={()=>go('traces')}>{t('查看全部链路','View all traces')}</button>
    </Empty>}
    {sessions.length>0&&<>
      <Metrics sessions={sessions} cohorts={cohorts} topic={topic} filter={filter}/>
      <div className={styles.filters}>
        <input type="search" placeholder={t('搜编号或对话','Search cases or messages')} aria-label={t('搜索对话','Find a conversation')}
          value={get('search')} onChange={e=>update({search:e.target.value,case:null,...clear},true)}/>
        <select value={topic} aria-label={t('题型','Topic')} onChange={e=>filter(e.target.value)}>
          <option value="">{t('全部题型','All topics')}</option>
          {distinct(sessions.map(s=>s.topic)).map(k=><option key={k}>{k}</option>)}
        </select>
        <select value={code} aria-label={t('筛选问题','Filter issues')} onChange={e=>update({issue:e.target.value,case:null,...clear})}>
          <option value="">{t('全部案例','All cases')}</option>
          <option value="failed">{t('业务未通过','Failed checks')}</option>
          <option value="miss">{t('业务未过但 L1、L2 通过','Missed by L1 and L2')}</option>
          {sessions.some(s=>s.requests.some(r=>r.matched))&&<option value="matched">{t('同输入不同结果','Same inputs, different results')}</option>}
          {sessions.some(s=>s.requests.some(r=>r.contrasts?.length))&&<option value="paired">{t('含配对复验','Paired studies')}</option>}
          {options.map(k=><option key={k} value={k}>{label(k,t)}</option>)}
        </select>
        <span className="small quiet">{visible.length}/{byCase.size} {t('例','cases')}</span>
        {(topic||code||query)&&<button className="link" onClick={()=>update({issue:null,topic:null,search:null,case:null,...clear})}>{t('清空','Clear')}</button>}
      </div>
      {!!entry?<div className={styles.workspace}>
        <nav ref={list} className={'card '+styles.cases} aria-label={t('选择案例','Choose case')}>
          {visible.map(([key,rows])=>{
            const current=rows.filter(s=>s.cohort===cohorts[cohorts.length-1]);
            const missed=rows.some(s=>(s.planId?s.joint:s.business)==='failed');
            return <button key={key} aria-current={key===entry[0]?'true':undefined}
              onClick={()=>{
                update({case:key,...clear});
                if(top.current&&top.current.getBoundingClientRect().top<0)top.current.scrollIntoView({block:'start'});
              }}>
              <span><b>{key}</b> {rows[0].topic}</span>
              <span className="tiny quiet">{rows[0].channel} {current.length>0&&<span>{label(current[0].cohort,t)} {managed(current)&&'L1 + L2 '}{primary(current).passed}/{current.length}</span>}
                {missed&&<i aria-label={t('有未通过的场次','Includes a failure')}/>}</span>
            </button>;
          })}
        </nav>
        <div className={styles.detail} ref={top}>
          <div className={styles.head}>
            <h2>{entry[0]} · {arm.topic} <span className="quiet small">{arm.channel}</span></h2>
            <div className="row wrap">{trials.map(n=><button key={n} className={'button dense '+(trial===n?'primary':'')}
              aria-pressed={n===trial} onClick={()=>update({case:entry[0],trial:n,request:null,cohort:null})}>
              {t('第 '+n+' 次','Trial '+n)}</button>)}</div>
          </div>
          <div className={styles.flows}>
            {cohorts.map(name=><Conversation cohort={name} key={name}
              session={pair.find(s=>s.cohort===name)} active={active} choose={choose}/>)}
          </div>
          <div ref={focus} className={styles.focus} tabIndex={-1}>
            {active&&selected&&<Inspector key={active} id={active} session={selected} other={other}
              open={(r,n)=>update({case:entry[0],trial:n,request:r.traceId,cohort:selected.cohort})}/>}
            <div className={styles.return}><button className="link" onClick={()=>top.current?.scrollIntoView({block:'start'})}>
              ↑ {t('返回此案例的对话','Back to conversations')}</button></div>
          </div>
        </div>
      </div>:<Empty title={t('没有匹配的对话','No matching conversations')} detail={t('尝试其他题型或重置筛选。','Try another topic or reset filters.')}/>}
    </>}
  </div>;
}
