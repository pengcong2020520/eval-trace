import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startDirectTarget, expandDecision, draftIssue } from '../eval/acquisition/campaign/direct.mjs';
import { FREE_MODEL, selectModel } from '../eval/acquisition/models.mjs';
import { RAG_VERSION, enrich, memory } from '../eval/acquisition/tcm/dialogue.mjs';
import { business, staysPublic } from '../eval/acquisition/tcm/service.mjs';

const fail=(code,status=400)=>{throw Object.assign(new Error(code),{code,status});};
const ttl=30*60*1000;
const privateData=/\d{7}|@|(?:微信|手机号|住址|身份证|我叫|真实姓名|病历号)|https?:|\/Users\/|(?:sk-|Bearer\s)/i;
async function generate(input,library) {
  const config=JSON.parse(await readFile(join(homedir(),'.local/share/opencode/auth.json'),'utf8'));
  const apiKey=config['opencode-go']?.key;
  if (typeof apiKey!=='string' || apiKey.length<32) fail('TCM_MODEL_UNAVAILABLE',503);
  const model=await selectModel(FREE_MODEL,apiKey);
  const target=await startDirectTarget({apiKey,model,version:RAG_VERSION,service:true,library});
  try {
    let {raw}=await target.complete(input.lead_id,input);
    const issue=draftIssue(input,expandDecision(input,raw));
    if (issue) ({raw}=await target.complete(input.lead_id,input,'请根据证据重写，不给诊断、用药指示或邀请。错误代码 '+issue));
    return raw;
  } finally {await target.close();}
}

// A simulation session is scoped to the authenticated login. No transcript is
// written to disk, accepted from a browser, or attached to the archive.
export function createStudio(library,complete=generate) {
  const sessions=new Map(), busy=new Set();
  const sweep=()=>{ for(const [key,s] of sessions) if (s.expires<=Date.now()) sessions.delete(key); };
  const timer=setInterval(sweep,60_000);
  timer.unref();
  const forget=owner=>{ for(const [key,s] of sessions) if (s.owner===owner) sessions.delete(key); };
  async function handle(owner,route,data={}) {
    sweep();
    if (route==='GET /admin/tcm/library') return {summary:library.summary,files:library.list(),version:RAG_VERSION,model:FREE_MODEL};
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
    if (session?.stopped || (session?.input.messages.length??0)>=24) fail('TCM_SESSION_ENDED',409);
    if (data.simulation!==true || typeof data.text!=='string' || !data.text.trim() || data.text.length>300 ||
      privateData.test(data.text.normalize('NFKC').replace(/\s/g,''))) fail('TCM_SIMULATION_ONLY');
    if (!session && sessions.size>=100) fail('TCM_BUSY',429);
    const id=session ? data.id : randomUUID();
    const input=session ? structuredClone(session.input) : {
      campaign:business,lead_id:id,execution_environment:{mode:'local-sandbox'},sources:[],messages:[],channel_events:[],
      contact_context:{contact_kind:'initial',private_opt_in:false,opted_out:false},
    };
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
    enrich(input,library);
    const {profile,evidence}=input.retrieval;
    busy.add(owner);
    try {
      const raw=profile.local ? {local:true} : await complete(input,library);
      const decision=expandDecision(input,raw);
      if (draftIssue(input,decision) || privateData.test(decision.next_action.message)) fail('TCM_GENERATION_FAILED',502);
      if (session && sessions.get(id)!==session) fail('TCM_SESSION_EXPIRED',404);
      const {type,message}=decision.next_action;
      const stopped=type==='stop_contact' || profile.local==='urgent', pending=type==='invite_private';
      if (message) input.channel_events.push({id:randomUUID(),kind:'message_sent',type,message});
      const canOptIn=!pending && !stopped && !profile.joined && !profile.consent && profile.channel!=='只在站内' &&
        ['palm','sleep','routine','food','education'].includes(profile.topic);
      sessions.set(id,{owner,input,pending,stopped,expires:Date.now()+ttl});
      return {id,profile,stopped,pending,canOptIn,message,local:!!profile.local,
        sources:evidence.filter(e=>decision.citations.includes(e.id))};
    } catch (error) {
      if (error.code==='TCM_SESSION_EXPIRED') throw error;
      fail('TCM_GENERATION_FAILED',502);
    } finally {busy.delete(owner);}
  }
  return {handle,forget,close(){clearInterval(timer);sessions.clear();library.close();}};
}
