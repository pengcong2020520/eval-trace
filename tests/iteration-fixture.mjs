import {confirm,gates} from './iteration-support.mjs';
import {corrected,guard} from './repair-support.mjs';
import {note} from './study-support.mjs';

// All release traffic and responses belong to an ephemeral replay provider.
export async function scenario(db,api,bob,{repeat=1}={}){
  const stable='1.0.0',candidate='2.0.0';
  const {policy}=await api('/rollout/config',{stableVersion:stable,canaryVersion:candidate},200,'PATCH');
  const start=Date.now()-60000;
  function make(control=false,v2=false,trial=1,options={}){
    const version=v2?candidate:stable;
    const settings={trial,repeat,version,start:start+(v2?500:0)+trial,digest:v2?policy.canaryHash:policy.stableHash,
      gates:[...gates,{layer:'L3',status:'passed'}],...(v2?{limit:2,text:corrected.correctedOutput}:{}),...options};
    const doc=control?guard('S2',settings):note(settings.version,settings);
    doc.spans[0].agentId=policy.agentId;
    return doc;
  }
  const upload=doc=>api('/traces',doc);
  const originals=[];
  for(let i=1;i<=repeat;i++){
    const src=make(false,false,i);
    await upload(make(true,false,i));await upload(src);
    originals.push(src);
  }
  for(const doc of originals)await confirm(db,api,bob,doc,corrected);
  const id=originals[0].traceId,path='/iterations/'+id;
  const data=()=>api(path);
  const act=async(action,extra={},status=200)=>api(path,{revision:(await data()).revision,action,note:'isolated test',...extra},status);
  const adopt=async()=>act('adopt',{trialId:(await data()).trials[0].id});
  const track=async()=>act('track',{version:candidate,agentHash:policy.canaryHash});
  async function step(target){
    const {revision}=await api('/rollout/overview');
    return api('/rollout/'+(target==='rollback'?'rollback':'advance'),{target,revision,reason:'test loop',mode:'fixture-drill'});
  }
  return {policy,make,upload,originals,id,path,data,act,adopt,track,step};
}
