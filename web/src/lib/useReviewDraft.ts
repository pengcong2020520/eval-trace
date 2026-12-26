import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { emptyFields,queuePath } from './review';
import type { Fields,Question,Saved } from './review';
import type { RedGreen } from './types';

// The server binds a decision to its reviewer, exact material and current revision.
// Serialize saves for this one item. A slow draft must never arrive after submit.
export function useReviewDraft(item:Question) {
  const path=queuePath+'/'+item.id;
  const [fields,set]=useState<Fields>(()=>({...emptyFields,...item.draft}));
  const [error,setError]=useState<unknown>();
  const [status,setStatus]=useState<'new'|'saved'|'modified'|'saving'>(item.draft?'saved':'new');
  const current=useRef(fields),saved=useRef(fields),revision=useRef(item.revision);
  const pending=useRef(Promise.resolve()),done=useRef(false);
  function change(partial:Partial<Fields>) {
    if(done.current)return;
    const updated={...current.current,...partial};
    current.current=updated;set(updated);setStatus('modified');setError(undefined);
  }
  function body() {return {binding:item.binding,revision:revision.current,fields:current.current};}
  function flush() {
    const next=pending.current.then(async()=>{
      if(done.current||current.current===saved.current)return;
      setStatus('saving');
      const sent=body();
      const result=await api<{revision:number}>(path+'/draft',{body:sent});
      revision.current=result.revision;saved.current=sent.fields;
      setStatus(current.current===saved.current?'saved':'modified');
      setError(undefined);
    });
    pending.current=next.catch(e=>{setError(e);setStatus('modified');});
    return next;
  }
  useEffect(()=>{
    if(current.current===saved.current)return;
    const timer=setTimeout(()=>void flush().catch(()=>{}),450);
    return ()=>clearTimeout(timer);
  },[fields]);
  useEffect(()=>()=>{void flush().catch(()=>{});},[]);
  async function submit() {
    await flush();
    done.current=true;
    try{return await api<Saved>(path+'/submit',{body:body()});}
    catch(e){done.current=false;throw e;}
  }
  const [preview,setPreview]=useState<{fields:Fields;tdd?:RedGreen;error?:unknown}>();
  const needsCheck=!item.independent&&item.kind==='single'&&fields.verdict==='fail';
  const canCheck=needsCheck&&(fields.check==='reference'||!!fields.phrase.trim())&&!!fields.correctedOutput.trim();
  useEffect(()=>{
    if(!canCheck)return;
    const controller=new AbortController();
    const timer=setTimeout(async()=>{
      try {
        await flush();
        if(controller.signal.aborted)return;
        const {tdd}=await api<{tdd:RedGreen}>(path+'/verify',{body:body(),signal:controller.signal});
        if(!controller.signal.aborted)setPreview({fields,tdd});
      } catch(error) {if(!controller.signal.aborted)setPreview({fields,error});}
    },280);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[canCheck,fields]);
  return {fields,change,flush,submit,status,error,needsCheck,canCheck,
    preview:canCheck&&preview?.fields===fields?preview:null};
}
