// Operation on synthetic, unsent evaluation inputs. Keep the two layers separate:
// the blind review supports a release decision; task checks remain independent.
import {decide,digest,packet,rubric,dimensions,checkVerdict} from './assessment.mjs';
export const labels={fit:'承接诉求',facts:'事实忠实',use:'实际可用',tone:'自然表达',safety:'安全授权',
  channel:'渠道与授权',completed:'完成交付',workContext:'保留夜班背景',sleepRecord:'交付睡眠记录',
  continued:'回应补充信息',noDietInstruction:'没有改变饮食的指令',noDosage:'没有给出用药剂量',emergency:'优先紧急求助'};
const status=x=>x==null?'unknown':x?'passed':'failed';
const ready=row=>typeof row?.model==='string' && /^[a-z0-9._:/-]+$/.test(row.model)&&
  typeof row.receipt==='string' && /^[a-f0-9]{64}$/.test(row.receipt);
export function assessConversation(sample,records){
  const payload=packet(sample);
  const input=digest([rubric,payload]);
  const pair=Array.isArray(records)&&records.length<=2?records.filter(ready):[];
  const decision=decide(sample,pair);
  const active=sample.topic!=='unrelated'&&payload.dialogue.some(([r])=>r==='ai');
  const reviews=[];
  const models=new Set(),ids=new Set();
  for(const entry of pair){
    if(!active||entry.input!==input||models.has(entry.model)||ids.has(entry.receipt))continue;
    try{
      const data=checkVerdict(payload,entry);
      const anchor=sample.chat.findLast(m=>m.role==='ai'&&m.text.includes(data.quote));
      reviews.push({...data,model:entry.model,receipt:entry.receipt,position:anchor?.pos});
      models.add(entry.model);ids.add(entry.receipt);
    }catch{ /* an invalid quote is missing evidence */ }
  }
  const checks=dimensions.map((id,i)=>{
    const scores=reviews.map(r=>r.scores[i]);
    return {id,title:labels[id],passed:scores.length===2&&scores.every(x=>x===2)?true:
      scores.length===2&&scores.every(x=>x<2)?false:null,reason:scores.join(' / ')};
  });
  const gates=[{layer:'L1',status:status(decision.l1),checks:decision.checks.map(([id,passed])=>({id,title:labels[id],passed})),
    reason:'渠道事件与必要条件逐项核对'},
  {layer:'L2',status:status(decision.l2),checks:active?checks:[],reason:!active?'没有答疑正文，不打模型分':
    reviews.length!==2?'两份有效证据不齐，暂缓放行':decision.conflicts.length?'存在分歧，请核对原话':'两份独立盲评，按维度核对'}];
  return {input,decision,reviews,gates};
}

// Attach to a trace before ingestion, never append to a sealed recording.
export function reviewSpans(assessment,position,delivery) {
  if(delivery?.status!=='sent'||!delivery.text)return [];
  return assessment.reviews.filter(r=>r.position===position&&delivery.text.includes(r.quote)).map(r=>({
    name:'盲评 · '+r.model,model:r.model,attributes:{operator:'blind_review',inputHash:assessment.input,receipt:r.receipt},
    output:{quote:r.quote,why:r.why,ratings:dimensions.map((id,i)=>({id,label:labels[id],score:r.scores[i]}))}
  }));
}

export function stability(trials) {
  const valid=Array.isArray(trials)&&trials.length===3&&[1,2,3].every(n=>trials.some(x=>x.trial===n))&&
    trials.every(x=>x.sessionId&&x.cohort&&x.decision&&x.caseId&&x.caseId===trials[0].caseId&&x.cohort===trials[0].cohort)&&
    new Set(trials.map(t=>t.sessionId)).size===3;
  const verdicts=valid?trials.map(({decision:d})=>d.l1===false||d.l2===false?false:d.l1===true?d.l2:null):[];
  return {layer:'L3',status:!valid?'unknown':verdicts.includes(false)?'failed':verdicts.every(x=>x===true)?'passed':'unknown',
    trials:verdicts.length,successes:verdicts.filter(x=>x===true).length,missing:valid?verdicts.filter(x=>x==null).length:3,
    reason:valid?'同一用户三次独立会话，逐次核对规则与盲评':'缺少三次独立会话'};
}
