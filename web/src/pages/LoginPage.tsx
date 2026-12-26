import demoUsers from '../../../app/eval/fixtures/demo-accounts.json';
import { useState } from 'react';
import { ArrowRight, Check, ChevronRight, Fingerprint, Languages, LoaderCircle, LockKeyhole, UserRound } from 'lucide-react';
import { useLang } from '../lib/i18n';
import { Logo } from '../components/Identity';
import { Problem } from '../components/Shared';
import styles from './Login.module.css';

export default function LoginPage({demo,signIn}:{demo:boolean;signIn:(username:string,password:string)=>Promise<void>}) {
  const {lang,setLang,t}=useLang();
  const [name,setName]=useState(demo?demoUsers.admin:'');
  const [choice,reset]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<unknown>();
  const roles=[[demoUsers.admin,t('管理员','Administrator')],[demoUsers.developer,t('开发者','Developer')]];
  return <main className={styles.page}>
    <header><div className="row"><Logo/><strong>Eval Trace</strong></div>
      <button className="button flat" onClick={()=>setLang(lang==='zh'?'en':'zh')}><Languages size={16}/>{t('English','简体中文')}</button>
    </header>
    <div className={styles.layout}>
      <section className={styles.intro}>
        <div className={styles.caption}><span className="dot"/> {t('智能体评测平台','Agent evaluation workspace')}</div>
        <h1>{t('从一次回答，','Start with an answer.')}<br/>{t('追到每一步。','Trace each step.')}</h1>
        <p>{t('查看真实输入与输出，定位检索和生成问题，再用回归用例验证改动。','Inspect inputs and outputs, find retrieval and generation issues, and verify changes with regression cases.')}</p>
        <svg viewBox="0 0 430 140" aria-hidden="true" className={styles.figure}>
          <g stroke="#cddfdc" strokeDasharray="3 5">{[16,96,176,256,336,416].map(x=><path key={x} d={'M'+x+' 0v140'}/>)}</g>
          <path d="M16 20h32v36h42v36h143" fill="none" stroke="#9bc1bc" strokeWidth="1.5"/>
          <rect x="16" y="12" width="399" height="14" rx="5" fill="#11796f"/>
          <rect x="58" y="49" width="118" height="14" rx="5" fill="#89cfc5"/>
          <rect x="99" y="85" width="75" height="14" rx="5" fill="#66b6b4"/>
          <rect x="184" y="85" width="204" height="14" rx="5" fill="#179086"/>
          <rect x="196" y="121" width="33" height="11" rx="4" fill="#9ddbd8"/>
          <rect x="233" y="121" width="123" height="11" rx="4" fill="#63b7ae"/>
        </svg>
      </section>
      <form className={styles.form} onSubmit={async e=>{
        e.preventDefault(); if(busy)return;
        setBusy(true);setError(undefined);
        const form=new FormData(e.currentTarget);
        try {await signIn(String(form.get('username')),String(form.get('password')));} catch(e){setError(e);}finally{setBusy(false);}
      }}>
        <div className="column">
          <h2>{t('登录工作台','Sign in to your workspace')}</h2>
          <p className="quiet">{demo?t('本机演示已填好账号和密码。','Local demo credentials are filled in.'):t('请使用管理员分配的账号。','Use your assigned credentials.')}</p>
        </div>
        {demo && <div className={styles.accounts}>{roles.map(([id,label])=>
          <button type="button" aria-pressed={name===id} key={id} onClick={()=>{setName(id);reset(n=>n+1);setError(null);}}>
            <span>{label}</span><small>{id}</small>{name===id && <Check size={16}/>}
          </button>)}</div>}
        <label className="field">{t('账号','Account')}<span><UserRound size={17}/>
          <input required autoComplete="username" name="username" key={choice} defaultValue={name} onChange={e=>setName(e.target.value)}/></span></label>
        <label className="field">{t('密码','Password')}<span><LockKeyhole size={17}/>
          <input required type="password" autoComplete="current-password" name="password" key={choice} defaultValue={demo?demoUsers.password:''}/></span></label>
        <Problem error={error}/>
        <button type="submit" className="button primary" disabled={busy}>{t('进入工作台','Sign in')}{busy?<LoaderCircle className="spin" size={17}/>:<ArrowRight size={17}/>}</button>
        <div className={styles.note}><Fingerprint size={15}/>{demo?t('仅本机可用','Local demo'):t('受控访问','Restricted access')}<ChevronRight size={13}/>Eval Trace</div>
      </form>
    </div>
  </main>;
}
