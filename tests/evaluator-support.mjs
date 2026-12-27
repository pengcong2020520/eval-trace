import {recorded,ballots} from './generation-support.mjs';
export async function calibratedExample(api,input='What time?'){
  const {path,doc,original,variant,change}=recorded({prefix:'',input});
  await api('/traces',doc);
  await api('/detection/'+doc.traceId+'/panel',ballots(original,undefined,input));
  const {binding}=await api(path);
  const edit=await api(path+'/generation',{binding,change:{writerId:change.writerId,edit:{from:original,to:variant}}});
  const rate=(source,text,scores)=>api(path+'/semantic',{binding,source,panel:ballots(text,scores,input)});
  const result=await rate({studyId:edit.id},variant);
  return {path,doc,original,variant,binding,rate,result};
}
