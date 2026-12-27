// Producer-side helper. Only fingerprints go into span attributes. The host
// keeps the private request, credentials and provider implementation locally.
import {createHash} from 'node:crypto';

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
export function generationProfile({revision,instructions,request,sampling,schema,tools}){
  if(![revision,instructions].every(v=>typeof v==='string'&&v.trim())||!object(request)||
    !object(sampling)||!Object.keys(sampling).length||schema===undefined||!Array.isArray(tools))
    throw Error('INCOMPLETE_RECIPE');
  const recipe={revision:digest(revision),sampling:digest(sampling),schema:digest(schema),tools:digest(tools)};
  return {recipe,settings:digest(recipe),instructions:digest(instructions),payload:digest(request)};
}

// The caller supplies a local adapter for a locked model revision. It returns
// {receipt,text} or {receipt,reason} after running the usual output guards.
// An exception, malformed response or duplicate receipt aborts the trial.
export async function runGenerationPairs({profile,model,input,baseline,repeat=3},generate,evaluate,submit){
  const spec=structuredClone(input);
  const {field,request,replacement,criteria,evaluator}=spec;
  const frozen=structuredClone(profile),config=generationProfile(frozen);
  if(!Number.isInteger(repeat)||repeat<3||repeat>10||!Object.hasOwn(request,field)||
    typeof replacement!=='string'||request[field]===replacement||!replacement.trim()||
    digest(request)!==config.payload||model!==baseline.model||
    ['payload','instructions','settings'].some(k=>config[k]!==baseline.attributes[k]))throw Error('RECIPE_CHANGED');
  const seen=new Set([baseline.attributes.receipt]);
  for(let slot=1;slot<=repeat;slot++){
    const output={};
    for(const arm of slot%2?['control','variant']:['variant','control']){
      const task=structuredClone(frozen);
      if(arm==='variant')task.request[field]=replacement;
      const payload=digest(task.request);
      const res=await generate({...task,model});
      if(!res||typeof res.receipt!=='string'||!res.receipt.trim()||seen.has(res.receipt.trim()))throw Error('MISSING_RECEIPT');
      const receipt=res.receipt.trim();
      seen.add(receipt);
      const proof={model,receipt,payload,settings:config.settings,instructions:config.instructions,evaluator};
      if(res.reason&&res.text==null){
        output[arm]={...proof,status:'blocked',reason:res.reason};
      }else{
        if(res.reason||typeof res.text!=='string'||!res.text.trim())throw Error('MISSING_OUTPUT');
        const checks=await evaluate(res.text,structuredClone(criteria));
        if(!Array.isArray(checks)||checks.length!==criteria.length||
          criteria.some((id,i)=>checks[i]?.id!==id||typeof checks[i]?.passed!=='boolean'))throw Error('INVALID_CHECKS');
        output[arm]={...proof,status:'scored',text:res.text,checks};
      }
    }
    await submit({scope:'raw',slot,repeat,pair:{input:structuredClone(spec),output}});
  }
}
