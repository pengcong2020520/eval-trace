import { validHistory, validText } from '../eval/conversation.mjs';
import { validateRetentionList, validateRevisionList } from '../eval/revise-simulator.mjs';
import { normalizeAttachments } from '../runtime/text-attachments.mjs';
import { decode, isObject, reject } from './contracts.mjs';
import { message } from './retrieval-evidence.mjs';

const list=value=>Array.isArray(value)?value:value?.role?[value]:value?.messages;
const textPart=p=>typeof p==='string'?p:
  !p?.role && (!p?.type||['text','input_text','output_text'].includes(p.type)) ? p?.text??p?.content : null;
function text(value) {
  if (typeof value==='string') return value;
  if (Array.isArray(value)) return value.map(textPart).filter(v=>typeof v==='string').join('\n');
  if (value?.role) return '';
  return [value?.text,value?.prompt,value?.content,value?.reply,value?.answer].find(v=>typeof v==='string') ?? '';
}

// OTLP uses both content and parts. Only flatten lossless text messages.
// Keep the original shape of anything else for inspection and rejection.
export function normalizeMessages(value) {
  if (!Array.isArray(value)) return value;
  return value.map(m=>{
    if (!isObject(m)||!['user','assistant'].includes(m.role) ||
        Object.keys(m).some(k=>!['role','content','parts'].includes(k)) ||
        ('content' in m && 'parts' in m)) return m;
    const content=m.content??m.parts;
    if (!Array.isArray(content)||!content.length||!content.every(p=>typeof textPart(p)==='string' &&
      (typeof p==='string'||Object.keys(p).every(k=>['type','text','content'].includes(k)) && !('text' in p && 'content' in p)))) return m;
    return {role:m.role,content:text(content)};
  });
}

// Reviewers may see text even if some of the original request cannot be
// replayed. This projection must never be used as proof of completeness.
function visible(payload) {
  const messages=list(payload);
  return Array.isArray(messages)?messages.filter(m=>['user','assistant'].includes(m?.role))
    .map(m=>({role:m.role,content:text(m.content??m.parts)})).filter(m=>m.content.trim()):[];
}

export function view(input,output) {
  const transcript=visible(output);
  const original=visible(input);
  if (!original.length&&text(input)) original.push({role:'user',content:text(input)});
  const responseIndex=transcript.findLastIndex(m=>m.role==='assistant');
  // A transcript may end at the newly submitted question. Its preceding
  // assistant message belongs to the history, even when the text repeats.
  if (original.at(-1)?.role==='user'&&transcript.at(-1)?.role==='user'&&
      original.every((m,i)=>m.role===transcript.at(i-original.length)?.role&&m.content===transcript.at(i-original.length)?.content)) {
    return {messages:transcript,reply:'',followup:[],silent:true};
  }
  const reply=responseIndex>=0?transcript[responseIndex].content:text(output);
  const followup=responseIndex>=0?transcript.slice(responseIndex+1):[];
  const preceding=responseIndex>=0?transcript.slice(0,responseIndex):transcript;
  const messages=preceding.some(m=>m.role==='user')?preceding:original;
  if (input?.revision && typeof input.revision==='string' && !transcript.length) messages.push({role:'user',content:input.revision});
  if (messages===original && messages.at(-1)?.role==='assistant' && messages.at(-1).content===reply) messages.pop();
  return {messages,reply,followup,silent:responseIndex<0 && transcript.length>0 && !reply.trim()};
}

const fields=new Set(['text','prompt','messages','attachments','revision','revisions','mustRetainAcrossRevisions']);
export function replayInput(input) {
  const data=typeof input==='string'?{text:input}:Array.isArray(input)||input?.role?{messages:list(input)}:input;
  if (!isObject(data)||Object.keys(data).some(k=>!fields.has(k)) ||
      ['messages','text','prompt'].filter(k=>k in data).length!==1) return null;
  const messages=normalizeMessages(data.messages);
  if ('messages' in data && (!validHistory(messages)||messages.at(-1)?.role!=='user')) return null;
  const prompt=messages?.at(-1)?.content??data.text??data.prompt;
  if (!validText(prompt)) return null;
  const {revision='',revisions,mustRetainAcrossRevisions,attachments=[]}=data;
  const exactRevision=v=>validText(v)&&v===v.trim();
  if (typeof revision!=='string' || (revision && (!exactRevision(revision)||revisions?.length)) ||
      revisions!==undefined && (!Array.isArray(revisions)||!revisions.every(exactRevision))) return null;
  if (!Array.isArray(attachments)||attachments.some(file=>!isObject(file)||
      Object.keys(file).some(k=>!['kind','path','content','sha256'].includes(k))||
      !validText(file.path)||!validText(file.content))) return null;
  try {
    normalizeAttachments(attachments);
    validateRevisionList(revision?[revision]:revisions??[]);
    validateRetentionList(mustRetainAcrossRevisions);
  } catch {return null;}
  return {prompt,...(messages?.length>1?{initialHistory:messages.slice(0,-1)}:{}),
    revision,attachments,...(revisions?{revisions}:{}),...(mustRetainAcrossRevisions!==undefined?{mustRetainAcrossRevisions}:{})};
}

export function reviewedInput(material) {
  const {messages}=material;
  if (material.truncated||material.replayable===false) return {messages,replayable:false};
  return messages.length===1 ? messages[0].content : {messages};
}

export function traceExample(source) {
  const {input,output,truncated}=source;
  const material=view(input,output);
  const transcript=list(output);
  const chat=Array.isArray(list(input))||Array.isArray(transcript);
  const scenario=replayInput(input);
  const hasTranscript=Array.isArray(transcript)&&transcript.some(m=>m?.role==='user');
  const complete=!truncated && (scenario || (input==null&&hasTranscript)) &&
    (!hasTranscript||validHistory(normalizeMessages(transcript)));
  // A complete output transcript can extend the original question. Do not
  // replace a different prompt or a longer history with a shorter transcript.
  const original=visible(input);
  if (!original.length&&scenario) original.push({role:'user',content:scenario.prompt});
  const matches=offset=>original.every((m,i)=>m.role===material.messages[offset+i]?.role&&m.content===material.messages[offset+i]?.content);
  const consistent=!hasTranscript||matches(0)||matches(material.messages.length-original.length);
  material.replayable=!!(complete&&consistent&&!scenario?.attachments.length&&!scenario?.revision&&!scenario?.revisions?.length);
  let observed=chat ? reviewedInput(material) : truncated ? {text:input,replayable:false} : input;
  // Direct imports retain verified text files and revision instructions.
  // A blind label cannot silently certify content hidden from the reviewer.
  if (chat&&complete&&consistent&&scenario&&
      (scenario.attachments.length||scenario.revision||scenario.revisions?.length||scenario.mustRetainAcrossRevisions)) {
    const {text,prompt,messages,...rest}=input;
    observed=hasTranscript?{messages:material.messages,...rest}:input;
  }
  const failedOutput=material.reply||material.silent||Array.isArray(transcript) ? material.reply :
    output==null?null:typeof output==='string'?output:JSON.stringify(output);
  return {input:observed,failedOutput,material};
}

// Sealed requests have a verified, owner-scoped predecessor chain. Use it
// only for a root. A selected child still describes that operation alone.
export function sourceExample(db,traceId,spanId,conversation) {
  const trace=decode(db.prepare('SELECT * FROM traces WHERE trace_id=?').get(traceId));
  const source=spanId?decode(db.prepare('SELECT * FROM spans WHERE trace_id=? AND span_id=?').get(traceId,spanId)):trace;
  if (!source||!trace) reject(404,'SOURCE_NOT_FOUND');
  const request=trace.metadata?.requestTrace;
  if (!request||source.parentSpanId) return {source,trace,...traceExample(source)};
  const history=conversation(db,trace);
  const initial=normalizeMessages(request.evaluation?.initialHistory??[]);
  const messages=[...visible(initial),...history.messages];
  const receipt=decode(db.prepare(`SELECT status,output_json,truncated FROM spans WHERE trace_id=?
    AND json_extract(attributes_json,'$.stage')='delivery'
    ORDER BY json_extract(attributes_json,'$.sequence') DESC LIMIT 1`).get(traceId));
  const delivered=receipt&&!receipt.truncated&&receipt.status!=='ERROR'?receipt.output:null;
  const reply=delivered?.status==='sent'?message(delivered):'';
  const silent=delivered?.status==='stopped';
  const replayable=!history.incomplete && !trace.truncated && validHistory(initial) && validHistory(messages) &&
    messages.at(-1)?.role==='user' && history.fixture.every(([,trigger,input])=>{
      const scenario=replayInput(input);
      return trigger==='user'&&scenario&&!scenario.initialHistory&&!scenario.attachments.length&&
        !scenario.revision&&!scenario.revisions?.length;
    });
  const material={messages,reply,silent,followup:[],replayable};
  return {source:trace,trace,material,input:reviewedInput(material),failedOutput:reply||silent?reply:null};
}
