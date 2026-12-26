import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import { Check, CheckCheck, Send, X } from 'lucide-react';
import { useLang } from '../lib/i18n';
import { useHotkeys } from '../lib/hotkeys';
import type { Category, Fields, Question, Saved, Verdict } from '../lib/review';
import { verdictName } from '../lib/review';
import { useReviewDraft } from '../lib/useReviewDraft';
import { Problem } from './Shared';
import { RedGreenResult } from './CaseFields';
import { ReviewConversation } from './ReviewConversation';
import styles from '../pages/Review.module.css';

export type EditorHandle={flush:()=>Promise<void>};
export default function ReviewEditor({item,categories,onSave,onDraft,locked,ref}:{
  item:Question;categories:Category[];onSave:(saved:Saved)=>void;onDraft:()=>void;locked:boolean;ref:Ref<EditorHandle>;
}) {
  const {t}=useLang(),note=useRef<HTMLTextAreaElement>(null);
  const {fields,change,flush,submit,status,error,needsCheck,canCheck,preview}=useReviewDraft(item);
  const [failure,setFailure]=useState<unknown>(),[sending,setSending]=useState(false);
  const pair=item.kind==='pairwise',disabled=locked||sending;
  const verdicts:[Verdict,string][]=pair?[['A','A'],['tie','T'],['B','B']]:[['pass','Y'],['fail','N']];
  const ready=!!fields.note.trim()&&!!fields.verdict&&(!needsCheck||
    (canCheck&&!preview?.error&&preview?.tdd?.passed!==false&&categories.some(c=>c.id===fields.failureId)));
  const label={new:t('未标注','Unmarked'),saved:t('草稿已保存','Draft saved'),
    modified:t('待保存','Unsaved'),saving:t('保存中…','Saving…')}[status];
  useEffect(()=>{if(status==='saved')onDraft();},[status]);
  useImperativeHandle(ref,()=>({flush}));
  function edit(changes:Partial<Fields>){if(!disabled){setFailure(undefined);change(changes);}}
  async function finish(){
    if(!ready||disabled)return;
    setSending(true);setFailure(undefined);
    try{onSave(await submit());}
    catch(e){setFailure(e);setSending(false);}
  }
  useHotkeys(event=>{
    if(disabled||event.repeat)return;
    if(event.ctrlKey||event.metaKey){
      if(event.key==='Enter'){event.preventDefault();void finish();}
      return;
    }
    const key=event.key.toUpperCase();
    const verdict=verdicts.find(([,shortcut])=>shortcut===key)?.[0];
    if(verdict){event.preventDefault();edit({verdict});}
    if(key==='C'){event.preventDefault();note.current?.focus();}
    if(!pair&&!item.independent&&/^[1-9]$/.test(key)){
      const category=categories[Number(key)-1];
      if(category){event.preventDefault();edit({verdict:'fail',failureId:category.id});}
    }
  },true);
  return <>
    <ReviewConversation item={item} quote={fields.quote} choose={quote=>edit({quote})}/>
    <section className={'card '+styles.editor}>
      <div className="title-row">
        <h2>{t('你的判断','Your decision')}</h2>
        <span className="row quiet small" aria-live="polite">{status==='saved'&&<CheckCheck size={14}/>}{label}</span>
      </div>
      <fieldset disabled={disabled} className={styles.form}>
        <div className={styles.verdict}>
          {verdicts.map(([v,key])=><button type="button" className={'button '+styles.option} key={v} data-value={v}
            aria-label={verdictName(v,t)} aria-pressed={fields.verdict===v} onClick={()=>edit({verdict:v})}>
            {v==='pass'?<Check size={15}/>:v==='fail'?<X size={15}/>:null}{verdictName(v,t)} <kbd>{key}</kbd>
          </button>)}
        </div>
        {needsCheck&&<div className="column">
          <b className="small">{t('主要失效原因','Primary failure')}</b>
          <div className={styles.categories}>
            {categories.map((category,i)=><button type="button" key={category.id} title={category.description}
              aria-pressed={fields.failureId===category.id} onClick={()=>edit({failureId:category.id})}>
              {i<9&&<kbd>{i+1}</kbd>}<strong>{category.id}</strong> {category.name}
            </button>)}
          </div>
          {categories.find(c=>c.id===fields.failureId)?.description&&<p className="quiet small break">
            {categories.find(c=>c.id===fields.failureId)?.description}</p>}
        </div>}
        <label className="field">
          <span>{t('判断理由','Reason')} <kbd>C</kbd></span>
          <textarea ref={note} aria-label={t('判断理由','Reason')} rows={3} maxLength={4000} value={fields.note}
            placeholder={t('哪句话回答了用户，或漏掉了什么？','What did the answer address or miss?')}
            onChange={e=>edit({note:e.target.value})} onKeyDown={e=>{if(e.key==='Escape')e.currentTarget.blur();}}/>
        </label>
        {needsCheck&&<div className={'column '+styles.tdd}>
          <div className="row spread"><b>{t('回归验收','Regression check')}</b><span className="quiet tiny">L1 · Red → Green</span></div>
          <div className="row">
            <select aria-label={t('断言类型','Assertion')} value={fields.check} onChange={e=>edit({check:e.target.value as Fields['check']})}>
              <option value="include">{t('必须包含','Must include')}</option>
              <option value="exclude">{t('不能包含','Must exclude')}</option>
              <option value="reference">{t('按参考回答复核','Review against reference')}</option>
              <option value="once">{t('至多一次','At most once')}</option>
            </select>
            {fields.check!=='reference'&&<input aria-label={t('检查短语','Check phrase')} maxLength={2000} placeholder={t('检查短语','Check phrase')}
              value={fields.phrase} onChange={e=>edit({phrase:e.target.value})}/>}
          </div>
          {fields.check==='reference'&&<p className="quiet small">{t('适合需要判断语义的问题。原样复发会被拦截，其他表达须另行复核。','For semantic questions. Repeating the error fails. Different wording requires independent review.')}</p>}
          {fields.check!=='reference'&&fields.quote&&!fields.phrase&&fields.check!=='include'&&fields.quote.length<=2000&&
            <button type="button" className="link" onClick={()=>edit({phrase:fields.quote})}>{t('用引用的原文检查','Use selected quote')}</button>}
          <label className="field">{t('修正后的回答','Corrected response')}
            <textarea rows={3} maxLength={16000} value={fields.correctedOutput} onChange={e=>edit({correctedOutput:e.target.value})}/>
          </label>
          {!canCheck?<p className="small quiet">{fields.check==='reference'?t('请填写一条可接受的回答。','Enter an acceptable response.'):t('填入短语和修正回答，检查规则能否拦住原回答。','Enter a phrase and a correction to test the rule.')}</p>:
            preview?.error?<Problem error={preview.error}/>:preview?.tdd?<RedGreenResult result={preview.tdd}/>:
              <p className="quiet small">{t('验证中…','Checking…')}</p>}
        </div>}
        {!pair&&!item.independent&&<p className="quiet small">{needsCheck?t('异常用例经两名审核者确认后自动启用回归。','A bad case activates after both reviewers agree.'):
          item.noReply[0]?t('未回复样本不参与裁判校准。','No-reply samples are excluded from calibration.'):
          t('独立复核时会隐藏你的判断和备注。','Your decision and notes stay hidden during independent review.')}</p>}
        <Problem error={error||failure}/>
      </fieldset>
      <div className={styles.submit}>
        <button type="button" className="button primary" onClick={finish} disabled={!ready||disabled}>
          <Send size={14}/>{sending?t('正在提交…','Submitting…'):t('提交并继续','Submit and continue')} <kbd>⌘ / Ctrl ↵</kbd>
        </button>
        <span className="tiny quiet">{t('提交后 5 秒内可撤销','Undo within 5 seconds')}</span>
      </div>
    </section>
  </>;
}
