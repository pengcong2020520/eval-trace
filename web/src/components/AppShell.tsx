import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, ChevronRight, ClipboardCheck, Database, FlaskConical, Gauge, Languages,
  LogOut, Menu, PanelLeftClose, PanelLeftOpen, Route as RouteIcon, Settings2, SquareTerminal, X } from 'lucide-react';
import { useLang } from '../lib/i18n';
import { message } from '../lib/api';
import { allowed, go, href, useQueryState } from '../lib/router';
import type { Route } from '../lib/router';
import { useToast, useWorkspace } from '../lib/context';
import { useMedia } from '../lib/hooks';
import { useHotkeys } from '../lib/hotkeys';
import { Busy, Empty, IconButton } from './Shared';
import { Logo } from './Identity';
import TracesPage from '../pages/TracesPage';

const Sandbox=lazy(()=>import('../pages/SandboxPage'));
const Datasets=lazy(()=>import('../pages/DatasetsPage'));
const Experiments=lazy(()=>import('../pages/ExperimentsPage'));
const Review=lazy(()=>import('../pages/ReviewAlignPage'));
const Settings=lazy(()=>import('./SettingsModal'));
const icons={traces:RouteIcon,datasets:Database,experiments:FlaskConical,review:ClipboardCheck,rollout:Gauge,sandbox:SquareTerminal};
const primary:Route[]=['traces','datasets','experiments','review','rollout'];

export default function AppShell() {
  const {user,health,demo,logout,switchDemo}=useWorkspace();
  const {page}=useQueryState();
  const {lang,t,setLang}=useLang();
  const toast=useToast();
  const [collapsed,setCollapsed]=useState(()=>localStorage.getItem('et-rail')==='closed');
  const [open,setOpen]=useState(false);
  const [settings,setSettings]=useState(false);
  const narrow=useMedia('(max-width: 860px)');
  const menu=useRef<HTMLButtonElement>(null);
  const rail=useRef<HTMLElement>(null);
  const pages=primary.filter(key=>allowed(user.role,key));
  const home=user.role==='reviewer'?'review':user.role==='user'?'sandbox':'traces';
  const labels={
    traces:t('链路观测','Traces'),datasets:t('评测集','Datasets'),experiments:t('实验对比','Experiments'),
    review:t('审核与校准','Review & Align'),rollout:t('灰度发布','Rollout'),sandbox:t('沙箱','Sandbox'),
  };
  const roles={user:t('开发者','Developer'),admin:t('管理员','Admin'),reviewer:t('审核员','Reviewer')};
  const valid=Object.hasOwn(labels,page) && allowed(user.role,page);
  const current:Route=valid?page:home;
  const mini=collapsed && !narrow;
  const bottom=user.role!=='reviewer';
  useEffect(()=>{
    if (!valid) go(home,{},true);
    document.title=labels[current]+' · Eval Trace';
  },[page,current,lang,valid,home]);
  useEffect(()=>{setOpen(false);},[current,narrow]);
  useEffect(()=>{
    if(open) rail.current?.querySelector<HTMLButtonElement>('button')?.focus();
  },[open]);
  function closeMenu(){setOpen(false);menu.current?.focus();}
  useHotkeys(e=>{ if(open && e.key==='Escape')closeMenu(); });
  function link(route:Route) {
    const Icon=icons[route];
    return <a key={route} href={href(route)} aria-current={current===route?'page':undefined} aria-label={labels[route]}
      title={labels[route]} onClick={e=>{
        if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
        e.preventDefault(); go(route); setOpen(false);
      }}><Icon size={18}/><span>{labels[route]}</span></a>;
  }
  function changeRail(){
    localStorage.setItem('et-rail',collapsed?'open':'closed');setCollapsed(!collapsed);
  }
  function onError(error:unknown){toast({text:message(error,t),error:true});}
  return <div className={'shell'+(mini?' mini':'')+(open?' nav-open':'')}>
    {open && <button className="backdrop" tabIndex={-1} aria-label={t('关闭导航','Close navigation')} onClick={closeMenu}/>}
    <aside className="rail" ref={rail} inert={narrow && !open}>
      <div className="brand"><Logo size={29}/><span>Eval Trace</span>
        {narrow && <IconButton label={t('收起导航','Hide navigation')} onClick={closeMenu}><X size={18}/></IconButton>}
      </div>
      <nav aria-label={t('工作台','Workspace')}>
        <div className="rail-group">{t('工作空间','Workspace')}</div>
        {pages.map(link)}
      </nav>
      <div className="grow"/>
      {bottom && <nav aria-label={t('工具','Tools')}><div className="rail-group">{t('工具','Tools')}</div>
        {link('sandbox')}
        {user.role==='admin' && <button title={t('接入设置','Connections')} aria-label={t('接入设置','Connections')}
          onClick={()=>{setOpen(false);setSettings(true);}}><Settings2 size={18}/><span>{t('接入设置','Connections')}</span></button>}
      </nav>}
      <div className="profile">
        <span className="avatar">{user.username[0].toUpperCase()}</span>
        <div className="grow"><b className="truncate">{user.username}</b><span>{roles[user.role]}</span></div>
        <IconButton label={t('退出登录','Sign out')} onClick={()=>void logout().catch(onError)}><LogOut size={16}/></IconButton>
      </div>
    </aside>
    <div className="stage" inert={open}>
      <header className="bar">
        <div className="row">
          {narrow?<button ref={menu} className="icon-btn" aria-label={t('打开导航','Open navigation')} onClick={()=>setOpen(true)}><Menu size={19}/></button>:
            <IconButton label={mini?t('展开侧栏','Expand sidebar'):t('收起侧栏','Collapse sidebar')} onClick={changeRail}>
              {mini?<PanelLeftOpen size={17}/>:<PanelLeftClose size={17}/>}
            </IconButton>}
          <span className="crumb quiet">Eval Trace</span><ChevronRight className="crumb quiet" size={13}/>
          <strong className="truncate">{labels[current]}</strong>
        </div>
        <div className="row bar-tools">
          <span className="mode"><i className="dot"/>{health.mode==='replay'?t('回放环境','Replay'):health.mode==='native'?t('模型环境','Native'):t('外部接入','External')}</span>
          {demo && <button className="switch" onClick={()=>void switchDemo().catch(onError)}
            title={t('切换演示账号','Switch demo account')} aria-label={t('切换演示账号','Switch demo account')}>
            <ArrowLeftRight size={14}/><span>{user.role==='admin'?'alice':'admin'}</span>
          </button>}
          <button className="switch" title={t('English','简体中文')} aria-label={t('English','简体中文')}
            onClick={()=>setLang(lang==='zh'?'en':'zh')}><Languages size={16}/><span>{t('EN','中')}</span></button>
          {mini && <IconButton label={t('退出登录','Sign out')} onClick={()=>void logout().catch(onError)}><LogOut size={16}/></IconButton>}
        </div>
      </header>
      <main className="view" key={current}>
        <Suspense fallback={<Busy/>}>
          {current==='traces'?<TracesPage openSettings={()=>setSettings(true)}/>:
            current==='sandbox'?<Sandbox/>:
            current==='datasets'?<Datasets/>:
            current==='experiments'?<Experiments/>:
            current==='review'?<Review/>:
              <div className="card"><Empty title={labels[current]} detail={t('可在现有控制台继续处理。','Continue in the existing console.')}>
                <a className="button primary" href="/?legacy=1#eval">
                  {t('打开控制台','Open console')}</a>
              </Empty></div>}
        </Suspense>
      </main>
    </div>
    {settings && user.role==='admin' && <Suspense fallback={<Busy/>}><Settings close={()=>setSettings(false)}/></Suspense>}
  </div>;
}
