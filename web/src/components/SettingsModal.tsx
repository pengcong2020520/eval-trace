import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { api } from '../lib/api';
import { useAbortableFetch } from '../lib/hooks';
import { dateTime, useLang } from '../lib/i18n';
import { snippets } from '../lib/snippets';
import { Badge, Busy, CodeBlock, CopyButton, Dialog, Pager, Problem, Tabs } from './Shared';

interface Key {
  id:string;name:string;scopes:string[];prefix:string;lastUsedMs:number|null;revokedMs:number|null;expiresMs:number|null;
}
const path='/api/v1/keys';
const examples=snippets(location.origin);
const pageSize=5;
export default function SettingsModal({close}:{close:()=>void}) {
  const {t}=useLang();
  const keys=useAbortableFetch<{items:Key[]}>(path);
  const [offset,setOffset]=useState(0);
  const [secret,setSecret]=useState('');
  const [pending,setPending]=useState(false);
  const [confirm,setConfirm]=useState('');
  const [error,setError]=useState<unknown>();
  const [lang,setLang]=useState<keyof typeof examples>('curl');
  const [tab,setTab]=useState<'keys'|'examples'>('keys');
  const scopes=[
    ['traces:write',t('上报链路','Write traces')],
    ['experiments:write',t('导入实验','Import experiments')],
    ['read',t('读取全局记录和内容','Read all records and payloads')],
  ];
  async function mutate(options:{values:FormData}|{id:string}) {
    setPending(true);setError(undefined);
    try {
      if ('id' in options) {
        await api(path+'/'+options.id,{method:'DELETE'});setConfirm('');setSecret('');
      } else {
        const form=options.values;
        const result=await api<Key & {secret:string}>(path,{body:{
          name:form.get('name'), scopes:form.getAll('scope'),expiresMs:Date.now()+Number(form.get('days'))*86400000,
        }});
        setSecret(result.secret);setOffset(0);
      }
      keys.retry();
    } catch (e) {setError(e);} finally { setPending(false); }
  }
  return <Dialog wide title={t('接入设置','Connections')} close={close}>
    <div className="column">
      <Tabs current={tab} choose={setTab} items={[[ 'keys',t('接口密钥','API keys')],['examples',t('接入示例','Integration examples')]]}/>
      {secret && <div className="card pad column">
        <b>{t('请立即保存密钥。关闭后无法再次查看。','Save this key now. You cannot retrieve it later.')}</b>
        <div className="row"><code className="break grow">{secret}</code>
          <CopyButton value={secret} label={t('复制密钥','Copy key')}/></div>
        <div className="row"><button className="link" onClick={()=>setSecret('')}>{t('已保存，隐藏密钥','Saved, hide key')}</button></div>
      </div>}
      {tab==='keys'?<>
        <form className="column" onSubmit={async e=>{
          e.preventDefault();await mutate({values:new FormData(e.currentTarget)});
        }}>
          <div className="form-grid">
            <label className="field">{t('密钥名称','Key name')}
              <input name="name" required maxLength={100} placeholder={t('例如，测试环境','e.g. Staging')}/></label>
            <label className="field">{t('有效期','Expires after')}
              <select name="days" defaultValue="30">{[1,7,30,90].map(days=>
                <option key={days} value={days}>{days} {t('天','days')}</option>)}</select></label>
          </div>
          <div className="actions">{scopes.map(([value,title])=>
            <label className="check-line" key={value} title={value}>
              <input type="checkbox" name="scope" value={value} defaultChecked={value==='traces:write'}/>{title}
            </label>)}
            <span className="grow"/><button className="button primary" disabled={pending||!!secret}><KeyRound size={15}/>{t('签发密钥','Create key')}</button>
          </div>
        </form>
        <Problem error={error}/><Problem error={keys.error} retry={keys.retry}/>
        {keys.loading&&!keys.data?<Busy/>:keys.data?.items.length?<>
          <div className="table-wrap"><table><thead><tr>
            <th>{t('名称与前缀','Name / prefix')}</th><th>{t('权限','Scopes')}</th><th>{t('最近使用','Last used')}</th>
            <th>{t('到期时间','Expires')}</th><th>{t('状态','Status')}</th></tr></thead>
          <tbody>{keys.data.items.slice(offset,offset+pageSize).map(k=><tr key={k.id}>
            <td className="break">{k.name}<br/><code className="quiet tiny">{k.prefix}…</code></td>
            <td>{k.scopes.map(s=><div key={s} className="tiny">{s}</div>)}</td>
            <td>{dateTime(k.lastUsedMs,true)}</td><td>{dateTime(k.expiresMs,true)}</td>
            <td>{k.revokedMs?<Badge>{t('已撤销','Revoked')}</Badge>:k.expiresMs && k.expiresMs<=Date.now()?<Badge>{t('已过期','Expired')}</Badge>:
              confirm===k.id?<div className="row">
                <button className="button destructive dense" disabled={pending} onClick={()=>mutate({id:k.id})}>{t('确认撤销','Revoke now')}</button>
                <button className="link" onClick={()=>setConfirm('')}>{t('取消','Cancel')}</button></div>:
              <button className="link" onClick={()=>setConfirm(k.id)}>{t('撤销','Revoke')}</button>}</td>
          </tr>)}</tbody></table></div>
          <Pager limit={pageSize} offset={offset} total={keys.data.items.length} change={setOffset}/>
        </>:<span className="small quiet">{t('还没有签发过密钥。','No keys issued yet.')}</span>}
      </>:<>
        <p>{t('给服务端配置一个有上报权限的密钥，环境变量名用','Store a key with trace write access on your server as')} <code>EVAL_TRACE_KEY</code>。</p>
        <p className="quiet small">{t('以下示例发送一条 OTLP/HTTP JSON 测试对话。请在受信任的服务端执行。','Run one OTLP/HTTP JSON example on a trusted server to send a sample chat.')}</p>
        <div><Tabs compact current={lang} choose={setLang} items={[[ 'curl','curl'],['Python','Python'],['TypeScript','Node · TypeScript']]}/></div>
        <CodeBlock value={examples[lang]} label={lang}/>
        <p className="small quiet">{t('回到链路观测，刷新后搜索 Hello。','Return to Traces, refresh and search for Hello.')}</p>
      </>}
    </div>
  </Dialog>;
}
