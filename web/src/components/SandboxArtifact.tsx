import { useState } from 'react';
import { BadgeCheck, Download, FileCheck2, FileText } from 'lucide-react';
import { api, ApiError, download } from '../lib/api';
import type { FileRef, Job } from '../lib/sandbox';
import { verifiedPreview } from '../lib/sandbox';
import { dateTime, number, useLang } from '../lib/i18n';
import { CopyButton, Dialog, IconButton, Problem } from './Shared';
import { Markdown } from './PayloadRenderer';

type Receipt={adopted:boolean;sha256:string;duplicate?:boolean;editDistance:number|null};
export default function SandboxArtifact({file,job}:{file:FileRef;job:Job}) {
  const {t}=useLang();
  const [busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
  const [preview,setPreview]=useState<{content:string;expiresAt:number}>();
  const [receipt,setReceipt]=useState<Receipt>();
  const [edit,toggle]=useState(false),[text,write]=useState('');
  async function open() {
    setBusy(true);setError(undefined);
    try {
      const result=await verifiedPreview(file);
      toggle(false);write(result.content);setPreview(result);
    } catch(e){setError(e);}finally{setBusy(false);}
  }
  async function adopt() {
    setBusy(true);setError(undefined);
    try {
      const result=await api<Receipt>('/tasks/adopt',{body:{
        threadId:job.threadId,taskId:job.taskId,path:file.path,sha256:file.sha256,editedText:edit?text:undefined,
      }});
      if(!result.adopted||result.sha256!==file.sha256)throw new ApiError('HASH_MISMATCH');
      setReceipt(result);toggle(false);
    }catch(e){setError(e);}finally{setBusy(false);}
  }
  const name=file.path.split('/').at(-1)||file.path;
  return <div className="column">
    <div className="row">
      <FileText size={16}/><span className="truncate grow small" title={file.path}>{name}</span>
      {receipt&&<BadgeCheck size={16} className="positive" aria-label={t('已采纳','Adopted')}/>}
      <button className="button dense" onClick={open} disabled={busy}>{t('校验并预览','Verify & preview')}</button>
    </div>
    {!preview&&<Problem error={error}/>}
    {preview&&<Dialog wide title={t('产物预览','Artifact preview')} close={()=>setPreview(undefined)} footer={<>
      <IconButton label={t('下载原文件','Download original')} onClick={()=>download(name,preview.content,'text/plain;charset=utf-8')}><Download size={16}/></IconButton>
      <span className="grow"/>
      <button className="button" onClick={()=>setPreview(undefined)}>{t('关闭','Close')}</button>
      {job.status==='completed'&&!receipt&&<button className="button primary" onClick={adopt} disabled={busy}>
        <FileCheck2 size={16}/>{t('采纳产物','Adopt artifact')}</button>}
    </>}>
      <div className="column">
        <b className="break">{file.path}</b>
        <div className="row small positive"><BadgeCheck size={16}/> SHA-256 {t('已核对','verified')}
          <span className="quiet">{t('链接有效至','Link expires')} {dateTime(preview.expiresAt)}</span></div>
        <div className="row"><code className="quiet tiny break">{file.sha256}</code><CopyButton value={file.sha256}/></div>
        <Problem error={error}/>
        {receipt?<p className="positive" role="status">{receipt.duplicate?t('这份产物已采纳','Previously adopted'):t('采纳成功','Adopted')}
          {' · '}{t('编辑距离','Edit distance')} {number(receipt.editDistance)}</p>:
          job.status==='completed'&&<label className="check-line"><input type="checkbox" checked={edit} onChange={e=>toggle(e.target.checked)}/>
            {t('记录修改后的内容用于计算编辑距离，保留原始文件','Compare edited text with the original without overwriting it')}</label>}
        <hr/>
        {edit?<textarea aria-label={t('修改后内容','Edited text')} value={text} onChange={e=>write(e.target.value)} rows={12}/>:
          <Markdown text={preview.content}/>}
      </div>
    </Dialog>}
  </div>;
}
