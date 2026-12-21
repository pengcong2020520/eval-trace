import { useEffect, useRef, useState } from 'react';
import { Quote, X } from 'lucide-react';
import { useLang } from '../lib/i18n';
import type { Question } from '../lib/review';
import { Conversation } from './PayloadRenderer';
import { Badge, IconButton } from './Shared';
import styles from '../pages/Review.module.css';

export function ReviewConversation({item,quote,choose}:{
  item:Question;quote:string;choose:(value:string)=>void;
}) {
  const {t}=useLang(),root=useRef<HTMLDivElement>(null);
  const [picked,set]=useState('');
  useEffect(()=>{
    function selected(){
      const selection=window.getSelection();
      if(!selection?.rangeCount||selection.isCollapsed){set('');return;}
      const text=selection.toString().trim();
      const within=[...root.current?.querySelectorAll('[data-answer]')??[]]
        .some(node=>node.contains(selection.anchorNode)&&node.contains(selection.focusNode));
      set(within&&item.outputs.some(output=>output.includes(text))?text:'');
    }
    document.addEventListener('selectionchange',selected);
    return ()=>document.removeEventListener('selectionchange',selected);
  },[item]);
  return <section className={'card '+styles.conversation}>
    <div className="title-row">
      <h2>{item.kind==='pairwise'?t('对比回答','Compare answers'):t('对话记录','Conversation')}</h2>
      <Badge tone={item.independent?'purple':'teal'}>{item.independent?t('独立复核','Independent review'):t('盲审','Blind review')}</Badge>
    </div>
    <div className={styles.turns}>
      {item.truncated&&<p className="small danger">{t('原文已截断，判断时请注明缺失信息。','Source truncated. Note any missing context.')}</p>}
      <Conversation items={item.messages}/>
      <div className={styles.answers} ref={root}>
        {item.outputs.map((output,i)=><div className={styles.answer} key={i}>
          <div className="row spread">
            <b>{item.kind==='pairwise'?t('回答 ','Answer ')+(i?'B':'A'):t('AI 助手','AI assistant')}</b>
            <span className="tiny quiet">{t('待评','To review')}</span>
          </div>
          {item.noReply[i]?<span className="quiet">{t('本轮未回复','No reply this turn')}</span>:
            <div className={styles.verbatim} data-answer={i}>{output}</div>}
        </div>)}
      </div>
      {(item.followup?.length??0)>0&&<>
        <div className={styles.divider}>{t('用户后续消息，不计入本轮输入','Later messages · not part of this input')}</div>
        <Conversation items={item.followup!}/>
      </>}
    </div>
    {!item.noReply.every(Boolean)&&<div className={styles.quoteBar}>
      <button type="button" className="button dense" disabled={!picked||picked.length>3000}
        onPointerDown={e=>e.preventDefault()} onClick={()=>{choose(picked);window.getSelection()?.removeAllRanges();}}>
        <Quote size={14}/>{t('引用原文','Quote selection')}</button>
      {quote?<><q className="truncate grow" title={quote}>{quote}</q>
        <IconButton label={t('移除引用','Remove quote')} onClick={()=>choose('')}><X size={14}/></IconButton></>:
        <span className="small quiet">{picked.length>3000?t('最多 3000 字','Up to 3000 characters'):
          t('在待评回答中选一段作为依据','Select evidence in an answer')}</span>}
    </div>}
  </section>;
}
