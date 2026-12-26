import defaults from '../../../app/eval/defaults.json';
import { useState } from 'react';
import { ArrowDownRight, CheckCircle2 } from 'lucide-react';
import type { Cell, Observation, Report } from '../lib/review';
import { dateTime, number, percent, shortId, useLang } from '../lib/i18n';
import { message } from '../lib/api';
import { Badge, Empty, Pager } from './Shared';
import { Conversation } from './PayloadRenderer';
import { messages } from '../lib/payload';
import styles from './JudgeAlignment.module.css';

function inputTurns(text:string){
  try{
    const turns=messages(JSON.parse(text));
    if(turns.length)return turns;
  }catch{ /* A plain text prompt is valid. */ }
  return [{role:'user',content:text}];
}

function Evidence({row}:{row:Observation}){
  const {t}=useLang();
  const verdict=(pass:boolean)=><Badge tone={pass?'good':'bad'}>{pass?t('通过','Pass'):t('未通过','Fail')}</Badge>;
  return <article className={styles.evidence}>
    <div className="row spread">
      <b>{row.cell.toUpperCase()}</b>
      <span className="quiet mono tiny" title={row.id}>{shortId(row.id)}</span>
    </div>
    {row.input&&<Conversation items={inputTurns(row.input)}/>}
    {row.output?<div className={styles.output}>
      <strong>{t('AI 助手','AI assistant')}</strong>
      <p>{row.output}</p>
    </div>:<p className="small quiet">{t('该报告不含回答原文。','The report does not include the answer.')}</p>}
    <div className={styles.reasons}>
      <div>
        <div className="row"><b>{t('人工理由','Human rationale')}</b>{verdict(row.humanPass)}</div>
        <p>{row.note||t('未记录理由','No note recorded')}</p>
      </div>
      <div>
        <div className="row"><b>{t('裁判引用','Judge evidence')}</b>{verdict(row.judgePass)}</div>
        {row.quotes.length?row.quotes.map((quote,i)=><q key={i}>{quote}</q>):
          <p>{t('未记录可核对的引文','No verifiable quotes recorded')}</p>}
      </div>
    </div>
  </article>;
}

export default function CalibrationMatrix({report,stale,published}:{report:Report;stale:boolean;published:boolean}){
  const {t}=useLang();
  const [filter,choose]=useState<Cell>(report.fp?'fp':report.fn?'fn':report.tp?'tp':'tn');
  const [offset,setOffset]=useState(0);
  const items=report.cases.filter(row=>row.cell===filter);
  const names:Record<Cell,string>={tp:t('一致通过','Both pass'),tn:t('一致未通过','Both fail'),
    fp:t('裁判误放','False positive'),fn:t('裁判误拦','False negative')};
  function cell(id:Cell){
    const agrees=id==='tp'||id==='tn';
    return <button className={styles.cell} key={id} type="button" aria-pressed={filter===id} data-agrees={agrees}
      onClick={()=>{choose(id);setOffset(0);}}>
      <span>{id.toUpperCase()} · {names[id]}</span>
      <b>{number(report[id])}</b>
      {agrees?<CheckCircle2 size={16}/>:<ArrowDownRight size={17}/>}
    </button>;
  }
  const metrics=[
    ['TPR',t('人工通过中判对','Human passes recognized'),percent(report.tpr)],
    ['TNR',t('人工不通过中判对','Human failures recognized'),percent(report.tnr)],
    ["Cohen’s κ",t('扣除随机一致','Chance-adjusted agreement'),number(report.cohenKappa,3)],
  ];
  return <div className={styles.analysis}>
    <section className={'card '+styles.summary}>
      <div className="title-row">
        <h2>{t('人机一致性','Agreement')}</h2>
        <Badge tone={published?'good':stale?'neutral':report.passed?'teal':'warn'} dot>
          {published?t('已发布','Published'):stale?t('旧版规则','Older rubric'):report.passed?t('可发布','Eligible'):t('仅供诊断','Diagnostic only')}
        </Badge>
      </div>
      <div className="column pad">
        <div className="row quiet small spread wrap">
          <span>{report.source==='import'?t('导入数据','Imported'):report.source==='cli'?'CLI':t('服务端重评','Server run')} · {dateTime(report.createdMs,true)}</span>
          <span>{t('样本','Samples')} {report.cases.length}</span>
        </div>
        <div className={styles.metrics}>
          {metrics.map(([name,detail,value])=><div key={name}><span className="small">{name}</span><b>{value}</b>
            <span className="tiny quiet">{detail}</span></div>)}
        </div>
        <div className={styles.matrix} role="group" aria-label={t('混淆矩阵','Confusion matrix')}>
          <span/><b>{t('裁判通过','Judge pass')}</b><b>{t('裁判未通过','Judge fail')}</b>
          <b>{t('人工通过','Human pass')}</b>{cell('tp')}{cell('fn')}
          <b>{t('人工未通过','Human fail')}</b>{cell('fp')}{cell('tn')}
        </div>
        <p className="small quiet">{t('点选矩阵中的数字查看每条判断。','Select a cell to inspect the individual decisions.')}</p>
        <hr/>
        <b>{t('发布条件','Publication checks')}</b>
        <p className="small quiet">{t('独立复核的真实测试样本至少 '+defaults.calibration.samples+' 条，两类各 '+defaults.calibration.perClass+' 条以上。TPR、TNR 均不低于 '+100*defaults.calibration.minimumRate+'%。',
          'Use at least '+defaults.calibration.samples+' independently reviewed live test samples, '+defaults.calibration.perClass+' per class. Both TPR and TNR must reach '+100*defaults.calibration.minimumRate+'%.')}</p>
        {stale&&<span className="small danger">{t('评分标准已更新，请按新版重评。','Re-evaluate with the current rubric.')}</span>}
        {report.reasons.map(reason=><div key={reason} className={styles.reason}>{message(reason,t)}</div>)}
      </div>
    </section>
    <section className="card">
      <div className="title-row"><h2>{filter.toUpperCase()} · {names[filter]}</h2><Badge>{items.length}</Badge></div>
      {items.length===0&&<Empty title={t('没有这类样本','No samples in this cell')}/>}
      {items.slice(offset,offset+5).map(row=><Evidence key={row.id} row={row}/>)}
      <Pager offset={offset} total={items.length} limit={5} change={setOffset}/>
    </section>
  </div>;
}
