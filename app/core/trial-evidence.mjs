import { digest } from '../eval/validation.mjs';
import { conversationInput, trialBinding, validHistory, validText } from '../eval/conversation.mjs';
import { replayInput } from './replay-input.mjs';
import { isObject } from './contracts.mjs';

const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/i.test(value)?value.toLowerCase():null;
const provided=value=>value!==undefined&&value!==null;
const scoringFields=['judgeDigest','judgeFingerprint','judgeVersion','judgeId','judge','judgeConfig',
  'rubricId','rubricVersion','rubricIds','rubric','rubricHash','rubricDigest','evaluatorId','evaluatorVersion','evaluator',
  'conditionDigest','scoring','scoringHash','criteria','mustRetainAcrossRevisions'];

function hasContent(value) {
  if (typeof value==='string') return validText(value);
  if (Array.isArray(value)) return !!replayInput(value);
  if (!isObject(value)) return false;
  // Labels cannot stand in for a prompt or a missing file. Extra metadata
  // stays in the digest even when it is not needed to validate the text.
  const {language,version,locale,metadata,source,question,query,businessQuestion,options,...input}=value;
  // Imported choices are evidence only together with a real question. Digest
  // the original object, including option order, even though this is not a replay.
  if ('options' in value && (!Array.isArray(options)||!options.length||!options.every(validText))) return false;
  const aliases=[question,query,businessQuestion].filter(provided);
  if (aliases.length) {
    if (aliases.length>1||'text' in input||'prompt' in input||'messages' in input) return false;
    input.text=aliases[0];
  }
  return !!replayInput(input);
}

// A repetition count inferred from the longest row is a UI bound, not a
// declaration that every row was scheduled that many times.
export function trialPlan(report,row,samples,sampleCount) {
  const actual=samples.length;
  const counts=[report.repeatK,report.repeat,report.config?.repeatK,report.config?.repeat,
    row.repeatK,row.repeat,row.total,row.trialCount].filter(provided)
    .map(n=>typeof n==='string'&&/^\d+$/.test(n)?Number(n):n);
  const reasons=[];
  if (counts.some(n=>!Number.isSafeInteger(n)||n<1||n!==actual)||
      provided(report.sampleCount)&&report.sampleCount!==sampleCount) reasons.push('TRIAL_COUNT_MISMATCH');
  const successes=samples.filter(t=>(t?.pass??t?.passed)===true).length;
  if (!row.trials&&row.total>1 || provided(row.successes)&&row.successes!==successes ||
      row.trials&&typeof row.passed==='boolean'&&row.passed!==(successes===actual))
    reasons.push('OUTCOME_UNVERIFIED');
  if (row.trials) {
    for (const key of ['trialIndex','trial','trialId']) {
      const indices=samples.map(t=>t?.[key]);
      if (indices.every(v=>!provided(v))) continue;
      const start=indices.includes(0)?0:1;
      if (new Set(indices).size!==samples.length||indices.some(v=>key==='trialId'?!validText(v):
        !Number.isSafeInteger(v)||v<start||v>=samples.length+start)) {
        reasons.push('TRIAL_INDEX_CONFLICT');
        break;
      }
    }
  }
  return {planned:Number.isSafeInteger(counts[0])?counts[0]:null,reasons};
}

function scoring(report,row,raw,item,reasons) {
  const layers=[item,report,report.config,row,raw].filter(isObject);
  const conditions={};
  for (const layer of layers) {
    // A result may carry both a rule and its observation. Only compare the
    // declared condition, never the observed pass bit, reason or output.
    if (Array.isArray(layer.checks)) {
      const rules=layer.checks.filter(c=>isObject(c)&&(provided(c.rule)||provided(c.expected)))
        .map(c=>[c.id??c.name??null,c.rule??null,c.expected??null]);
      if (rules.length) {
        if (conditions.rules&&digest(conditions.rules)!==digest(rules)) reasons.add('SCORING_CONFLICT');
        conditions.rules=rules;
      }
    }
    for (const key of ['assertions','assertionSpec','l1Assertions',...scoringFields]) {
      if (!provided(layer[key])) continue;
      const field=['assertionSpec','l1Assertions'].includes(key)?'assertions':key;
      if (Object.hasOwn(conditions,field)&&digest(conditions[field])!==digest(layer[key])) reasons.add('SCORING_CONFLICT');
      conditions[field]=layer[key];
    }
  }
  // Keep reported digests, and only a fingerprint for configuration objects.
  const {assertions=null,...other}=conditions;
  const scoringEvidence=Object.fromEntries(Object.entries(other).map(([key,value])=>[key,sha(value)??digest(value)]));
  return {assertions,scoringHash:Object.keys(conditions).length?digest(conditions):null,
    ...(Object.keys(scoringEvidence).length?{scoringEvidence}:{})};
}

function declaredInputs(layer,reasons,fallback) {
  const values=[layer.input,layer.prompt].filter(v=>v!==undefined);
  if (layer.messages!==undefined) values.push({messages:layer.messages});
  const history=layer.initialHistory??layer.history;
  if (layer.initialHistory!==undefined&&layer.history!==undefined&&digest(layer.initialHistory)!==digest(layer.history))
    reasons.add('INPUT_CONFLICT');
  const extras=['attachments','revision','revisions'].filter(key=>layer[key]!==undefined);
  if (!values.length&&fallback!==undefined&&(history!==undefined||extras.length)) values.push(fallback);
  return values.map(value=>{
    if (history===undefined&&!extras.length) return value;
    const input=typeof value==='string'?{text:value}:Array.isArray(value)?{messages:value}:{...value};
    if (history!==undefined) {
      if (!validHistory(history)) reasons.add('INPUT_UNVERIFIED');
      else if (input.messages) {
        if (!Array.isArray(input.messages)||digest(input.messages.slice(0,-1))!==digest(history)) reasons.add('INPUT_CONFLICT');
      } else if (history.length) {
        input.messages=[...history,{role:'user',content:input.text??input.prompt??null}];
        delete input.text;
        delete input.prompt;
      }
    }
    for (const key of extras) {
      if (key in input&&digest(input[key])!==digest(layer[key])) reasons.add('INPUT_CONFLICT');
      input[key]=layer[key];
    }
    return input;
  });
}

// Keep observed trial evidence first. A declared row or frozen snapshot is
// useful for checking it, but must never overwrite contradictory observations.
export function trialEvidence(report,row,raw,item,plan,server) {
  const reasons=new Set(plan.reasons);
  if (['blocked','cancelled','unconfirmed','running','queued','skipped'].includes(raw.status)||
      (provided(raw.pass)&&provided(raw.passed)&&raw.pass!==raw.passed)) reasons.add('OUTCOME_UNVERIFIED');
  if ([raw.taskFailureCode,raw.failureCode].includes('REPLAY_TAPE_MISSING')) reasons.add('REPLAY_TAPE_MISSING');
  const header=raw!==row?declaredInputs(row,reasons):[];
  const declarations=[...declaredInputs(raw,reasons,header[0]),...header];
  const input=declarations.length?declarations[0]:server?item.input:null;
  const hashes=[raw.inputSha256,row.inputSha256].filter(provided);
  const bindings=[raw.inputBindingSha256,row.inputBindingSha256].filter(provided);
  const inputHash=hasContent(input)?digest(input):null;
  const inputType=Array.isArray(input)?'array':typeof input;
  if (!inputHash || hashes.some(v=>!sha(v)) || bindings.some(v=>!sha(v))) reasons.add('INPUT_UNVERIFIED');
  if (item) declarations.push(item.input);
  if (declarations.some(v=>!hasContent(v))) reasons.add('INPUT_UNVERIFIED');
  if (declarations.some(v=>hasContent(v)&&digest([v])!==digest([input]))) reasons.add('INPUT_CONFLICT');
  if ([raw.inputHash,row.inputHash].filter(provided).some(v=>sha(v)!==inputHash)) reasons.add('INPUT_CONFLICT');
  const scenario=replayInput(input);
  const promptHash=scenario?digest(conversationInput(scenario.prompt,scenario.initialHistory)):inputHash;
  const revisions=raw.revisionHistory;
  if (revisions!==undefined&&(!Array.isArray(revisions)||!revisions.every(validText))) reasons.add('INPUT_UNVERIFIED');
  if (server&&(!hashes.length||!bindings.length)) reasons.add('INPUT_UNVERIFIED');
  if (scenario&&(server||typeof input!=='string')) {
    const expected=digest(trialBinding(scenario));
    if (bindings.some(v=>sha(v)&&sha(v)!==expected)) reasons.add('INPUT_CONFLICT');
    if (!bindings.length&&hashes.some(v=>sha(v)!==inputHash)) reasons.add('INPUT_UNVERIFIED');
    const requested=scenario.revision?[scenario.revision]:scenario.revisions??[];
    if (revisions!==undefined&&digest(revisions)!==digest(requested)) reasons.add('INPUT_CONFLICT');
    if (server&&requested.length&&!revisions) reasons.add('INPUT_UNVERIFIED');
  }
  if (hashes.some(v=>sha(v)&&sha(v)!==promptHash&&sha(v)!==inputHash) ||
      new Set(bindings.map(sha)).size>1) reasons.add('INPUT_CONFLICT');
  return {
    input,inputHash,inputType,planned:plan.planned,...scoring(report,row,raw,item,reasons),
    ...(provided(raw.trialId)?{reportedTrialId:raw.trialId}:{}),
    ...(provided(raw.trialIndex??raw.trial)?{reportedTrialIndex:raw.trialIndex??raw.trial}:{}),
    ...(Array.isArray(revisions)?{revisionHistory:revisions,revisionHash:revisions.length?digest(revisions):null}:{}),
    ...(bindings.length?{inputBindingSha256:sha(bindings[0])}:{}),
    ...(hashes.length?{reportedInputSha256:sha(hashes[0])}:{}),
    ...(reasons.has('INPUT_CONFLICT')?{declaredInputHash:digest(item?.input??row.input??row.prompt??null)}:{}),
    reasons:[...reasons],
  };
}
