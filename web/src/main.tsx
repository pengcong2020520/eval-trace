import demoUsers from '../../app/eval/fixtures/demo-accounts.json';
import './styles/tokens.css';
import './styles/primitives.css';
import './styles/layout.css';

import { Component, useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { api, sessionKey, token } from './lib/api';
import { Session, Toast } from './lib/context';
import type { ToastItem } from './lib/context';
import { I18n, initialLanguage, useLang } from './lib/i18n';
import type { Health, User } from './lib/types';
import { visit } from './lib/router';
import { Busy, Empty, Problem } from './components/Shared';
import AppShell from './components/AppShell';
import LoginPage from './pages/LoginPage';
class CrashBoundary extends Component<{children:ReactNode;fallback:ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){ return {failed:true}; }
  render(){return this.state.failed?this.props.fallback:this.props.children;}
}
function ToastMessage({item,remove}:{item:ToastItem;remove:()=>void}) {
  const dismiss=useEffectEvent(remove);
  useEffect(()=>{
    const timer=setTimeout(dismiss,item.ms ?? 3200);
    return ()=>clearTimeout(timer);
  },[item]);
  return <div className={'toast'+(item.error?' error':'')} role={item.error?'alert':'status'}>
    {item.error?<AlertCircle size={16}/>:<CheckCircle2 size={16}/>}<span>{item.text}</span>
    {item.action && <button onClick={()=>{remove();item.action?.run();}}>{item.action.label}</button>}
  </div>;
}
function NoticeProvider({children}:{children:ReactNode}) {
  const [items,set]=useState<(ToastItem & {id:string})[]>([]);
  const notify=useCallback((input:string|ToastItem)=>{
    const item=typeof input==='string'?{text:input}:input;
    set(old=>[...old.slice(-3),{...item,id:crypto.randomUUID()}]);
  },[]);
  return <Toast.Provider value={notify}>{children}<section className="toast-area">
    {items.map(item=><ToastMessage key={item.id} item={item} remove={()=>set(old=>old.filter(i=>i.id!==item.id))}/>)}
  </section></Toast.Provider>;
}

function App() {
  const {t}=useLang();
  const [user,setUser]=useState<User>();
  const [health,setHealth]=useState<Health>();
  const [failure,setFailure]=useState<unknown>();
  const demo=health?.authMode==='demo' && ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  function clear() { sessionStorage.removeItem(sessionKey);setUser(undefined); }
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    window.addEventListener('sessionexpired',clear);
    void (async()=>{
      try {
        const data=await api<Health>('/health',{signal});
        if (token()) {
          try { const result=await api<{user:User}>('/auth/me',{signal}); if (!signal.aborted) setUser(result.user); }
          catch { if (!signal.aborted) clear(); }
        }
        if (!signal.aborted) setHealth(data);
      } catch(error) { if (!signal.aborted) setFailure(error); }
    })();
    return ()=>{controller.abort();window.removeEventListener('sessionexpired',clear);};
  },[]);
  async function signIn(username:string,password:string) {
    const data=await api<{user:User;token:string}>('/auth/login',{body:{username,password}});
    if (token()) await api('/auth/logout',{body:{}}).catch(()=>undefined);
    sessionStorage.setItem(sessionKey,data.token);
    setUser(data.user);
  }
  async function logout() {
    try { await api('/auth/logout',{body:{}}); }
    finally { clear();visit('/',true); }
  }
  async function switchDemo() {
    if (!demo) return;
    await signIn(user?.role==='admin'?demoUsers.developer:demoUsers.admin,demoUsers.password);
    visit('/',true);
  }
  if (failure) return <Problem error={failure} retry={()=>location.reload()}/>;
  if (!health) return <Busy/>;
  if (!user) return <LoginPage demo={demo} signIn={signIn}/>;
  return <Session.Provider value={{user,health,demo,logout,switchDemo}}>
    <NoticeProvider key={user.id}>
      <CrashBoundary fallback={<Empty title={t('页面加载失败','Page unavailable')}>
        <button className="button" onClick={()=>location.reload()}>{t('重新载入','Reload')}</button></Empty>}>
        <AppShell/>
      </CrashBoundary>
    </NoticeProvider>
  </Session.Provider>;
}

function Root() {
  const [lang,setLang]=useState(initialLanguage);
  const i18n=useMemo(()=>({lang,setLang,t:(zh:string,en:string)=>lang==='en'?en:zh}),[lang]);
  useEffect(()=>{
    localStorage.setItem('eval_trace_lang',lang);
    document.documentElement.lang=lang==='en'?'en':'zh-CN';
  },[lang]);
  return <I18n.Provider value={i18n}><App/></I18n.Provider>;
}

createRoot(document.getElementById('root')!).render(<Root/>);
