import { BookOpen, File } from 'lucide-react';
import { number, object, pretty, useLang } from '../lib/i18n';
import { messages } from '../lib/payload';
import { Badge, CodeBlock, CopyButton } from './Shared';
import { Conversation, Fold, Markdown, TraceChat } from './PayloadRenderer';
import styles from './PayloadRenderer.module.css';

function Documents({value}:{value:unknown}) {
  const {t}=useLang();
  const record=object(value);
  const raw=record.documents??record.results??value, docs=Array.isArray(raw)?raw:[];
  const counts=object(record.counts),scope=object(counts.scope);
  const stages=[
    [t('知识片段','Corpus'),scope.total],[t('全文命中','Full-text hits'),counts.fulltext],
    [t('参与评分','Scored'),counts.scored],[t('通过初筛','Screened'),counts.screened],
    [t('已过滤','Filtered'),counts.filtered],[t('选入上下文','Selected'),counts.selected],
  ].filter(pair=>typeof pair[1]==='number');
  return <div className="column">
    {stages.length>0&&<div className={styles.stages}>{stages.map(([label,count])=>
      <div key={String(label)}><span className="small quiet">{String(label)}</span><b>{number(Number(count))}</b></div>)}</div>}
    {typeof counts.expansion==='string'&&counts.expansion&&<span className="small quiet">{t('扩展词','Expanded query')} · {counts.expansion}</span>}
    {docs.length===0?(Array.isArray(raw)?<p className="quiet">{t('没有返回文档','No documents returned')}</p>:<CodeBlock value={value}/>):null}
    {docs.map((item,i)=>{
      const doc=object(item);
      const id=pretty(doc.id??doc['document.id']??doc.document_id);
      const source=pretty(doc.source??doc.url??doc.page);
      const score=doc.score??doc['document.score'];
      const title=pretty(doc.title??doc['document.title']) || t('文档','Document')+' '+(i+1);
      const excerpt=pretty(doc.excerpt??doc.content??doc['document.content']??doc.text??(id?'':item));
      return <section className={'card '+styles.document} key={i}>
        <div className="row"><BookOpen size={15}/><strong className="grow">{title}</strong>
          {typeof score==='number'&&<Badge>{number(score,3)}</Badge>}
          {typeof doc.cited==='boolean'&&<Badge tone={doc.cited?'teal':'neutral'}>{doc.cited?t('已引用','Cited'):t('未引用','Not cited')}</Badge>}
        </div>
        {excerpt&&<p>{excerpt}</p>}
        {source&&<span className="small quiet">{source}{doc.line?' · L'+String(doc.line):''}</span>}
        {id&&<div className="row"><code className="tiny quiet">{id}</code><CopyButton value={id}/></div>}
      </section>;
    })}
  </div>;
}
function Artifact({value}:{value:unknown}) {
  const {t}=useLang();
  const file=object(value),src=pretty(file.url??file.src??file.path);
  const mime=pretty(file.mimeType??file.mime??file.contentType??file.type);
  const label=pretty(file.name??file.path) || t('产物','Artifact');
  // Only short-lived, same-origin preview routes or safe raster data URLs.
  const allowed=/^\/previews?\/[\w.-]+$/.test(src);
  const raster=/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(src);
  return <div className={'column '+styles.media}>
    <div className="row"><File size={16}/><span className="break">{label}</span><Badge>{mime}</Badge></div>
    {raster||allowed&&mime.startsWith('image/')?<img src={src} alt={label} loading="lazy"/>:
     allowed&&mime.startsWith('audio/')?<audio controls preload="none" src={src}/>:
     allowed&&mime.startsWith('video/')?<video controls preload="none" src={src}/>:
     <span className="small quiet">{t('仅展示文件信息，外部资源不会自动加载。','File details only. External resources are never loaded.')}</span>}
  </div>;
}
function render(input:unknown,kind:string) {
  const data=object(input);
  const items=messages(input);
  if (items.length) return <Conversation items={items}/>;
  if (Array.isArray(data.documents)||kind==='retrieval'&&typeof input==='object')return <Documents value={input}/>;
  if (Array.isArray(data.artifacts))return data.artifacts.map((file,i)=><Artifact value={file} key={i}/>);
  if (data.mimeType || data.contentType || kind==='artifact'&&data.path) return <Artifact value={input}/>;
  if (typeof input==='string')return <Markdown text={input}/>;
  return <CodeBlock value={input}/>;
}
export default function Payload({input,output,kind='agent',raw=false}:{input:unknown;output:unknown;kind?:string;raw?:boolean}) {
  const {t}=useLang();
  if (raw) return <Fold value={{input,output}}><CodeBlock value={{input,output}}/></Fold>;
  if (['generation','agent','chat','llm'].includes(kind)&&(messages(input).length||messages(output).length))
    return <TraceChat input={input} output={output}/>;
  const labels=kind==='tool'?[t('调用参数','Arguments'),t('工具返回','Result')]:
    kind==='retrieval'?[t('检索问题','Query'),t('召回结果','Retrieved documents')]:[t('输入','Input'),t('输出','Output')];
  return <div className="column">{[input,output].map((value,i)=><section key={i} className={styles.section}>
    <div className="row spread"><h4>{labels[i]}</h4>{value!=null&&<CopyButton value={pretty(value)}/>}</div>
    {value==null||value===''?<span className="quiet small">{t('未采集','Not captured')}</span>:
      <Fold value={value}>{render(value,i?kind:'input')}</Fold>}
  </section>)}</div>;
}
