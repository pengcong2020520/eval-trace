import { useEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { AlertCircle, Check, ChevronLeft, ChevronRight, Copy, Inbox, LoaderCircle, X } from 'lucide-react';
import { ApiError, copy, message } from '../lib/api';
import { useToast } from '../lib/context';
import { number, pretty, useLang } from '../lib/i18n';

export type Tone = 'neutral'|'good'|'bad'|'info'|'warn'|'purple'|'teal';
export function Badge({children,tone='neutral',dot=false}:{children:ReactNode;tone?:Tone;dot?:boolean}) {
  return <span className={'badge '+tone}>{dot && <i className="dot"/>}{children}</span>;
}
export function IconButton({label,className='',...rest}:ButtonHTMLAttributes<HTMLButtonElement> & {label:string}) {
  return <button type="button" className={'icon-btn '+className} title={label} aria-label={label} {...rest}/>;
}
export function CopyButton({value,label}:{value:string;label?:string}) {
  const {t}=useLang(), toast=useToast();
  const [done,setDone]=useState(false);
  useEffect(()=>{ if(done){const timer=setTimeout(()=>setDone(false),1600);return ()=>clearTimeout(timer);} },[done]);
  return <IconButton label={done?t('已复制','Copied'):label ?? t('复制','Copy')} onClick={async()=>{
    try { await copy(value); setDone(true); }
    catch (e) { toast({text:message(e,t),error:true}); }
  }}>{done?<Check size={15}/>:<Copy size={15}/>}</IconButton>;
}

export function Busy({label}:{label?:string}) {
  const { t }=useLang();
  return <div role="status" className="busy"><LoaderCircle className="spin" size={18}/>{label ?? t('加载中…','Loading…')}</div>;
}
export function Problem({error,retry}:{error:unknown;retry?:()=>void}) {
  const {t}=useLang();
  if (!error) return null;
  return <div role="alert" className="problem">
    <AlertCircle size={16}/><div>{message(error,t)}{error instanceof ApiError && <code>{error.code}</code>}</div>
    {retry && <button className="link" onClick={retry}>{t('重试','Retry')}</button>}
  </div>;
}

export function Empty({icon,title,detail,children}:{icon?:ReactNode;title:string;detail?:string;children?:ReactNode}) {
  return <div className="empty"><div className="empty-icon">{icon ?? <Inbox size={24}/>}</div>
    <h3>{title}</h3>{detail && <p>{detail}</p>}{children && <div className="row center wrap">{children}</div>}</div>;
}
export function Dialog({title,children,close,wide=false,drawer=false,footer}:{title:string;children:ReactNode;
  close:()=>void;wide?:boolean;drawer?:boolean;footer?:ReactNode}) {
  const {t}=useLang();
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className={drawer?'drawer':wide?'modal wide':'modal'} aria-label={title}
    onCancel={e=>{e.preventDefault();close();}} onClick={e=>{
      if (e.target!==ref.current) return;
      const r=ref.current.getBoundingClientRect();
      if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) close();
    }}>
    <header className="modal-head"><h2>{title}</h2><IconButton label={t('关闭','Close')} onClick={close}><X size={18}/></IconButton></header>
    <div className="modal-body">{children}</div>
    {footer && <footer className="modal-foot">{footer}</footer>}
  </dialog>;
}
export function CodeBlock({value,label}:{value:unknown;label?:string}) {
  const {t}=useLang(),text=pretty(value);
  return <div className="code-block"><div className="row spread"><span>{label ?? 'JSON'}</span>
    <CopyButton label={t('复制内容','Copy content')} value={text}/></div><pre>{text}</pre></div>;
}
export function Pager({offset,total,limit,change}:{offset:number;total:number;limit:number;change:(n:number)=>void}) {
  const {t}=useLang();
  if(total<=limit && !offset)return null;
  return <div className="pager">
    <span>{number(offset+1)}–{number(Math.min(offset+limit,total))} / {number(total)}</span>
    <IconButton label={t('上一页','Previous page')} disabled={!offset} onClick={()=>change(Math.max(0,offset-limit))}><ChevronLeft size={16}/></IconButton>
    <IconButton label={t('下一页','Next page')} disabled={offset+limit>=total} onClick={()=>change(offset+limit)}><ChevronRight size={16}/></IconButton>
  </div>;
}
export function Tabs<T extends string>({items,current,choose,compact=false,label}:{
  items:readonly (readonly [T,ReactNode])[];current:T;choose:(key:T)=>void;compact?:boolean;label?:string;
}) {
  return <div className={compact?'segmented':'tabs'} role="group" aria-label={label}>
    {items.map(([id,text])=><button type="button" key={id} aria-pressed={current===id} onClick={()=>choose(id)}>{text}</button>)}
  </div>;
}
