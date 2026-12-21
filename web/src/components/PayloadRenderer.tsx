import { Fragment, useState } from 'react';
import type { ReactNode } from 'react';
import { UserRound } from 'lucide-react';
import { number, pretty, useLang } from '../lib/i18n';
import { chat } from '../lib/payload';
import type { Message } from '../lib/payload';
import { AIIcon } from './Identity';
import styles from './PayloadRenderer.module.css';

function inline(text:string) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((token,i)=>{
    if (i%2===0) return token;
    return token.startsWith('**')?<strong key={i}>{token.slice(2,-2)}</strong>:<code key={i}>{token.slice(1,-1)}</code>;
  });
}
// Keep markup inert. Links, HTML and remote images in telemetry are untrusted.
export function Markdown({text}:{text:string}) {
  return <div className={styles.markdown}>{text.split('```').map((part,i)=>{
    if(i%2) return <pre key={i}>{part.replace(/^[\w-]{0,20}\n/,'')}</pre>;
    return <Fragment key={i}>{part.split('\n').map((line,j)=>{
      if(/^#{1,6} /.test(line)) return <h4 key={j}>{inline(line.replace(/^#+ /,''))}</h4>;
      if(/^[-*] /.test(line)) return <div key={j} className={styles.point}>{inline(line.slice(2))}</div>;
      return <div key={j}>{inline(line)||' '}</div>;
    })}</Fragment>;
  })}</div>;
}
export function Fold({value,children}:{value:unknown;children:ReactNode}) {
  const {t}=useLang();
  const [open,setOpen]=useState(false);
  const text=pretty(value);
  const bytes=new TextEncoder().encode(text).length;
  if(bytes<=4096)return <>{children}</>;
  return <div className="column">
    {open?children:<pre className={styles.preview}>{text.slice(0,320)}…</pre>}
    <div><button className="link" onClick={()=>setOpen(!open)} aria-expanded={open}>
      {open?t('收起','Collapse'):t('展开全部','Expand all')+' · '+number(bytes/1024,1)+' KiB'}</button></div>
  </div>;
}
export function Conversation({items,footer}:{items:Message[];footer?:ReactNode}) {
  const {t}=useLang();
  return <div className={styles.thread} data-testid="conversation">
    {items.map(({role,content},i)=>{
      const ai=['assistant','agent','ai','model'].includes(role);
      const human=['human','user'].includes(role);
      return <article className={styles.message} data-role={ai?'assistant':human?'user':'other'} key={i}>
        <div className={styles.label}>
          {ai?<AIIcon size={22}/>:human?<UserRound size={15}/>:null}
          <b>{ai?t('AI 助手','AI assistant'):human?t('用户','User'):role}</b>
        </div>
        <div className={styles.content}>
          {content?<Fold value={content}>{ai?<Markdown text={content}/>:<div className={styles.plain}>{content}</div>}</Fold>:
            <span className="quiet">{t('空消息','Empty message')}</span>}
        </div>
      </article>;
    })}
    {footer}
  </div>;
}

export function TraceChat({input,output}:{input:unknown;output:unknown}) {
  const {t}=useLang();
  const items=chat(input,output);
  const responded=items.some(m=>['assistant','ai','agent','model'].includes(m.role) && m.content);
  return <Conversation items={items} footer={!responded&&<div className={styles.noAnswer}>
    <AIIcon/>{t('未记录 AI 回复','No AI response recorded')}</div>}/>;
}
