import { object, pretty } from './i18n';

export interface Message {role:string;content:string}
export function asText(value:unknown):string {
  const block=object(value);
  if (Array.isArray(value)) return value.map(part=>{
    const v=object(part);
    return pretty(v.text??v.content??part);
  }).join('\n');
  return pretty(block.text??block.prompt??block.content??block.answer??block.reply??block.query??value);
}
export function messages(value:unknown):Message[] {
  const list=object(value).messages ?? value;
  if (!Array.isArray(list)) return [];
  return list.flatMap(raw=>{
    const {role,content,text,parts}=object(raw);
    if (typeof role!=='string') return [];
    return [{role:role.toLowerCase(),content:asText(content??parts??text??'')}];
  });
}
export function chat(input:unknown,output:unknown) {
  const incoming=messages(input),outgoing=messages(output);
  const prompt=incoming.length?incoming:input!=null && asText(input)?[{role:'user',content:asText(input)}]:[];
  const reply=outgoing.length?outgoing:output!=null&&asText(output)?[{role:'assistant',content:asText(output)}]:[];
  const included=prompt.every((m,i)=>m.role===reply[i]?.role && m.content===reply[i].content);
  return included ? reply : [...prompt,...reply];
}
export function preview(value:string,role='user') {
  if (!value || !/^\s*[{[]/.test(value)) return value;
  try {
    const data=JSON.parse(value),items=messages(data);
    return items.length?items.find(m=>m.role===role)?.content||'':asText(data);
  } catch {
    // Previews may end inside the last JSON string.
    const fragments=value.matchAll(/"(content|text|prompt|reply|query)"\s*:\s*("(?:[^"\\]|\\.)*(?:"|$))/g);
    const matches=Array.from(fragments);
    const found=matches[role==='assistant'&&matches.length>1&&value.includes('"user"')?1:0]?.[2];
    if (!found) return value;
    try{return JSON.parse(found.endsWith('"')?found:found+'"') as string;}catch{return found.slice(1);}
  }
}
