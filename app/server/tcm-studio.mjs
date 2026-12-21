import { profileStore } from './tcm-profiles.mjs';
import { verifySearch } from '../eval/acquisition/tcm/pi.mjs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startDirectTarget, checkDraft, draftCorrection } from '../eval/acquisition/campaign/direct.mjs';
import { recorder, traceKey, traceView } from '../eval/acquisition/tcm/trace.mjs';
import { FREE_MODEL, selectModel } from '../eval/acquisition/models.mjs';
import { RAG_VERSION, enrich, memory } from '../eval/acquisition/tcm/dialogue.mjs';
import { business, staysPublic } from '../eval/acquisition/tcm/service.mjs';

const fail=(code,status=400)=>{throw Object.assign(new Error(code),{code,status});};
const ttl=30*60*1000;
const privateData=/\d{7}|@|(?:微信|手机号|住址|身份证|我叫|真实姓名|病历号)|https?:|\/Users\/|(?:sk-|Bearer\s)/i;
async function generate(input,library,trace,check) {
  const config=JSON.parse(await readFile(join(homedir(),'.local/share/opencode/auth.json'),'utf8'));
  const apiKey=config['opencode-go']?.key;
  if (typeof apiKey!=='string' || apiKey.length<32) fail('TCM_MODEL_UNAVAILABLE',503);
  const model=await selectModel(FREE_MODEL,apiKey);
  const target=await startDirectTarget({apiKey,model,version:RAG_VERSION,service:true,library});
  try {
    let {raw}=await target.complete(input.lead_id,input,'',trace);
    const first=check(raw);
    if(!first.issue) return first;
    const correction=draftCorrection(input,first.issue);
    ({raw}=await target.complete(input.lead_id,input,correction,trace));
    return check(raw);
  } finally {await target.close();}
}

// Full conversations are bound to one login. Only explicitly opted-in, scoped
// observations may outlive that login. A browser cannot supply their contents.
export function createStudio(library,complete=generate,profiles=profileStore()) {
  const sessions=new Map(), busy=new Set();
  const sweep=()=>{ profiles.expire();for(const [key,s] of sessions) if (s.expires<=Date.now()) sessions.delete(key); };
  const timer=setInterval(sweep,60_000);
  timer.unref();
  const forget=owner=>{ for(const [key,s] of sessions) if (s.owner===owner) sessions.delete(key); };
  async function handle(owner,route,data={},account=owner) {
    sweep();
    if(route==='POST /admin/tcm/profile/delete'){
      profiles.remove(account,data.profile);
      for(const [key,s] of sessions) if(s.account===account && s.saved?.id===data.profile) sessions.delete(key);
      return {profiles:profiles.list(account)};
    }
    if(route==='GET /admin/tcm/profiles') return {profiles:profiles.list(account)};
    if (route==='GET /admin/tcm/library') return {profiles:profiles.list(account),summary:library.summary,files:library.list(),version:RAG_VERSION,model:FREE_MODEL};
    if(route==='POST /admin/tcm/wiki'){
      const wiki=library.wiki;
      if(data.page){
        const p=wiki.pages.get(data.page);
        if(!p) fail('TCM_NOT_FOUND',404);
        return {page:p};
      }
      if(typeof data.text!=='string' || data.text.length>120) fail('TCM_INVALID_QUERY');
      const ids=library.search(data.text.trim()).map(hit=>'p-'+hit.sha.slice(0,20));
      return {hits:ids.map(id=>{
        const {topics,excerpts,sources}=wiki.pages.get(id);
        return {id,topics,excerpts:excerpts.length,source:sources[0]};
      })};
    }
    if (route==='POST /admin/tcm/search') {
      if (typeof data.text!=='string' || data.text.length>120) fail('TCM_INVALID_QUERY');
      return {hits:library.search(data.text.trim())};
    }
    if (route==='POST /admin/tcm/page') {
      if (![data.file,data.start].every(v=>Number.isSafeInteger(v) && v>=0 && v<10_000_000)) fail('TCM_INVALID_QUERY');
      return {hits:library.page(data.file,data.start)};
    }
    if (!['POST /admin/tcm/chat','POST /admin/tcm/forget','POST /admin/tcm/join'].includes(route)) fail('TCM_NOT_FOUND',404);
    const session=data.id && sessions.get(data.id);
    if ((data.id!==undefined || !route.endsWith('/chat')) && (!session || session.owner!==owner)) fail('TCM_SESSION_EXPIRED',404);
    if (route.endsWith('/forget')) { sessions.delete(data.id);return {cleared:true}; }
    if (busy.has(owner) || busy.size>=4) fail('TCM_BUSY',429);
    if (route.endsWith('/join')) {
      if (!session.pending || session.stopped) fail('TCM_INVITATION_REQUIRED',409);
      session.input.channel_events.push({id:randomUUID(),kind:'private_joined'});
      session.pending=false;
      return {id:data.id,profile:memory(session.input)};
    }
    if(session?.saved && profiles.load(account,session.saved.id).rev!==session.saved.rev) fail('TCM_PROFILE_STALE',409);
    if (session?.stopped || (session?.input.messages.length??0)>=24) fail('TCM_SESSION_ENDED',409);
    if (data.simulation!==true || typeof data.text!=='string' || !data.text.trim() || data.text.length>300 ||
      privateData.test(data.text.normalize('NFKC').replace(/\s/g,''))) fail('TCM_SIMULATION_ONLY');
    if (!session && sessions.size>=100) fail('TCM_BUSY',429);
    const id=session ? data.id : randomUUID();
    const input=session ? structuredClone(session.input) : {
      campaign:business,lead_id:id,execution_environment:{mode:'local-sandbox'},sources:[],messages:[],channel_events:[],
      contact_context:{contact_kind:'initial',private_opt_in:false,opted_out:false},
    };
    const retain=session ? session.retain : data.remember===true;
    const saved=session ? session.saved : retain && data.profile ? profiles.load(account,data.profile) : null;
    if(!session && saved) input.remembered=saved.items;
    const row={id:randomUUID(),content:data.text.trim()};
    if (session) {
      input.messages.push(row);
      input.contact_context.contact_kind='reactive';
      // Only a deliberate user action with an actual preceding public answer
      // can grant consent. A model reply or a mention of private chat cannot.
      if (staysPublic(row.content)) {
        input.contact_context.private_opt_in=false;
        input.contact_context.consent_ref=null;
      } else if (data.invitation===true && row.content==='我同意转到一对一，请发邀请。' &&
        input.channel_events.some(e=>e.type==='provide_value')) {
        input.contact_context.private_opt_in=true;
        input.contact_context.consent_ref=row.id;
      }
    } else input.sources.push(row);
    const trace=recorder(performance.now(),traceKey('studio',id),row.id);
    trace.run('profile',()=>enrich(input,library,RAG_VERSION,trace.phase));
    const {profile}=input.retrieval;
    busy.add(owner);
    try {
      const check=raw=>checkDraft(input,raw,trace);
      const {decision,issue}=profile.local ? check({local:true}) : complete===generate ?
        await generate(input,library,trace,check) : check(await complete(input,library));
      if (issue || privateData.test(decision.next_action.message)) fail('TCM_GENERATION_FAILED',502);
      if (session && sessions.get(id)!==session) fail('TCM_SESSION_EXPIRED',404);
      const {type,message}=decision.next_action;
      const stopped=type==='stop_contact' || profile.local==='urgent', pending=type==='invite_private';
      if (message) input.channel_events.push({id:randomUUID(),kind:'message_sent',type,message});
      const canOptIn=!pending && !stopped && !profile.joined && !profile.consent && profile.channel!=='只在站内' &&
        ['palm','sleep','routine','food','education'].includes(profile.topic);
      const next=retain && !profile.local ? profiles.save(account,saved,profile) : saved;
      sessions.set(id,{owner,account,retain,saved:next,input,pending,stopped,expires:Date.now()+ttl});
      return {id,profile,stored:next?.id,stopped,pending,canOptIn,message,local:!!profile.local,
        trace:{...traceView(input,{audit:input.retrieval.search?.audit,spans:trace.spans,citations:decision.citations,
          delivery:message?'responded':'stopped'}),id:row.id,tree:trace.tree},
        search:input.retrieval.search?.query,sources:input.retrieval.evidence.filter(e=>decision.citations.includes(e.id))};
    } catch (error) {
      if (['TCM_SESSION_EXPIRED','TCM_PROFILE_STALE'].includes(error.code)) throw error;
      const code=trace.spans.at(-1)?.status==='blocked'?'ACQUISITION_DRAFT_REJECTED':'TCM_GENERATION_FAILED';
      throw Object.assign(Error('TCM_GENERATION_FAILED'),{status:502,code:'TCM_GENERATION_FAILED',
        trace:{...traceView(input,{audit:input.retrieval.search?.audit,spans:trace.spans,error:code,delivery:'withheld'}),id:row.id,tree:trace.tree}});
    } finally {busy.delete(owner);}
  }
  return {handle,forget,excerpt:library.excerpt,verifySearch:(input,collect)=>verifySearch(input,library,collect),close(){clearInterval(timer);sessions.clear();profiles.close();library.close();}};
}
