import { passHatK } from './metrics.mjs';
import { wilson } from './ab-statistics.mjs';

export function sampleRates(successes, trials, k) {
  if (!Number.isInteger(k) || k < 1 || trials < k) return {passAtK:null,passHatK:null};
  return {
    passAtK: 1 - passHatK(trials-successes,trials,k),
    passHatK: passHatK(successes,trials,k),
  };
}

// Standard normal tail approximation for one-degree-of-freedom chi-square.
function twoSided(z) {
  const t = 1/(1+0.2316419*z);
  const cdf = 0.3989422804014327*Math.exp(-z*z/2)*t*
    (0.31938153+t*(-0.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));
  return Math.min(1,2*cdf);
}

export function mcnemar(pairs) {
  const fixed = pairs.filter(([a,b])=>!a && b).length;
  const regressed = pairs.filter(([a,b])=>a && !b).length;
  const n = fixed + regressed;
  let pValue;
  if (n <= 25) {
    let mass = 2 ** -n, cumulative = mass;
    for (let i=1;i<=Math.min(fixed,regressed);i++) {
      mass *= (n-i+1)/i;
      cumulative += mass;
    }
    pValue = Math.min(1,2*cumulative);
  } else {
    pValue = twoSided(Math.max(0, Math.abs(fixed-regressed)-1)/Math.sqrt(n));
  }
  // With <6 discordant pairs even a unanimous exact test cannot reach 0.05.
  return { pairs:pairs.length, discordant:n, fixed, regressed,
    method:n<=25?'exact-binomial':'continuity-corrected-chi-square',
    pValue:pairs.length?pValue:null, status:n<6?'UNDERPOWERED':pValue<0.05?'SIGNIFICANT':'INCONCLUSIVE' };
}

const mean = values => values.reduce((a,b)=>a+b,0)/values.length;

// Frequency resampling avoids sorting two new latency arrays on each draw.
// Both sides always reuse the same item indices.
export function pairedBootstrap(pairs,{ statistic='mean', iterations=1000,seed=1729 }={}) {
  const data = pairs.filter(([a,b]) => Number.isFinite(a) && Number.isFinite(b));
  const n = data.length;
  const base = {pairs:n,statistic,method:'paired-percentile',delta:null,low:null,high:null,status:'UNDERPOWERED'};
  if (!n) return base;
  const sortBy = side => Array.from({length:n},(_,i)=>i).sort((a,b)=>data[a][side]-data[b][side]);
  const orders = statistic==='p95' ? [sortBy(0),sortBy(1)] : null;
  const weights = new Uint32Array(n).fill(1);
  function p95(side) {
    let rank = Math.ceil(0.95*n);
    for(const i of orders[side]) {
      rank -= weights[i];
      if (rank <= 0) return data[i][side];
    }
  }
  const estimate = () => {
    if (orders) return p95(1)-p95(0);
    let sum=0;
    for (let i=0;i<n;i++) sum += weights[i]*(data[i][1]-data[i][0]);
    return sum/n;
  };
  base.delta = estimate();
  if (n < (orders?20:10)) return base;
  const samples = [];
  for(let trial=0;trial<iterations;trial++) {
    weights.fill(0);
    for(let i=0;i<n;i++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      weights[Math.floor(n*seed/4294967296)]++;
    }
    samples.push(estimate());
  }
  samples.sort((a,b)=>a-b);
  const low=samples[Math.floor(0.025*iterations)],high=samples[Math.ceil(0.975*iterations)-1];
  return { ...base,low,high,iterations,status:low>0||high<0?'SIGNIFICANT':'INCONCLUSIVE' };
}

function known(values,reduce=mean) {
  return values.length && values.every(Number.isFinite) ? reduce(values) : null;
}
export function summarizeCases(rows,k) {
  const grouped = new Map();
  for (const trial of rows) {
    if (!grouped.has(trial.itemKey)) grouped.set(trial.itemKey,[]);
    grouped.get(trial.itemKey).push(trial);
  }
  return [...grouped].map(([id,trials])=>{
    const representative=trials.find(t=>t.passed===0) ?? trials[0];
    const aggregate=trials.length===1 && representative.status==='aggregate';
    const result=representative.result;
    const total=aggregate ? result.total ?? 1 : trials.length;
    const successes=aggregate ? result.successes ?? representative.passed : trials.reduce((sum,t)=>sum+t.passed,0);
    const reasons=new Set(trials.flatMap(t=>t.result.reasons??[]));
    const distinct=key=>new Set(trials.map(t=>t.result[key]??null));
    const inputs=distinct('inputHash'),bindings=distinct('inputBindingSha256');
    if (inputs.has(null)||bindings.size>1&&bindings.has(null)) reasons.add('INPUT_UNVERIFIED');
    if (distinct('inputType').size>1||inputs.size>1&&!inputs.has(null)||bindings.size>1&&!bindings.has(null)) reasons.add('INPUT_CONFLICT');
    if (distinct('revisionHash').size>1) reasons.add('INPUT_CONFLICT');
    if (distinct('scoringHash').size>1) reasons.add('SCORING_CONFLICT');
    const planned=result.planned??null;
    if (planned!==null&&planned!==total || distinct('planned').size>1) reasons.add('TRIAL_COUNT_MISMATCH');
    if (!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(successes)||successes<0||successes>total||
        trials.some(t=>![0,1].includes(t.passed))||aggregate&&total>1&&!Number.isSafeInteger(result.successes))
      reasons.add('OUTCOME_UNVERIFIED');
    const complete=!reasons.size;
    const currency=trials.every(t=>t.costCurrency===representative.costCurrency)?representative.costCurrency:null;
    return {
      id,title:result.title ?? id,traceId:representative.traceId,inputHash:result.inputHash ?? null,inputType:result.inputType,
      inputBindingSha256:result.inputBindingSha256??null,scoringHash:result.scoringHash??null,planned,reasons:[...reasons],
      revisionHash:result.revisionHash??null,
      successes:complete ? successes : null,total,passed:complete ? successes===total : null,
      passRate:complete ? successes/total : null, interval:complete ? wilson(successes,total) : null,
      ...(complete?sampleRates(successes,total,k):{passAtK:null,passHatK:null}),
      elapsedMs:known(trials.map(t=>t.elapsedMs)), cost:currency ? known(trials.map(t=>t.costAmount)) : null,currency,
      tokens:known(trials.map(t=>t.result.totalTokens)),
      highVariance:complete && successes>0 && successes<total,disagreement:trials.some(t=>t.result.disagreement===true),
      failureCode:result.failureCode ?? null,
    };
  });
}

export function runMetrics(rows,k) {
  const all=summarizeCases(rows,k);
  const cases=all.filter(c=>c.passed!==null);
  const total=cases.reduce((sum,c)=>sum+c.total,0);
  const passed=known(cases.map(c=>c.successes), values=>values.reduce((a,b)=>a+b,0));
  const currencies=new Set(cases.map(c=>c.currency));
  const currency=currencies.size===1 ? cases[0].currency : null;
  return { samples:all.reduce((sum,c)=>sum+c.total,0), cases:all.length,validSamples:total,validCases:cases.length,passed,k,
    l1:passed===null ? null : wilson(passed,total),
    passAtK:known(cases.map(c=>c.passAtK)), passHatK:known(cases.map(c=>c.passHatK)),
    p95Ms:known(cases.map(c=>c.elapsedMs), values=>values.sort((a,b)=>a-b)[Math.ceil(0.95*values.length)-1]),
    tokens:known(cases.map(c=>c.tokens)), cost:currency?known(cases.map(c=>c.cost)):null,currency };
}

export function compareCases(left,right) {
  const before = new Map(left.map(row=>[row.id,row])),after = new Map(right.map(row=>[row.id,row]));
  const cases = [...new Set([...before.keys(),...after.keys()])].map(id=>{
    const a=before.get(id),b=after.get(id);
    const reasons=new Set([...(a?.reasons??[]),...(b?.reasons??[])]);
    if (!a||!b) reasons.add('UNPAIRED_ITEMS_EXCLUDED');
    else {
      if (!a.inputHash||!b.inputHash) reasons.add('INPUT_UNVERIFIED');
      else if (a.inputHash!==b.inputHash||a.inputType!==b.inputType||a.revisionHash!==b.revisionHash) reasons.add('INPUT_CHANGED');
      if (a.inputBindingSha256!==b.inputBindingSha256)
        reasons.add(a.inputBindingSha256&&b.inputBindingSha256?'INPUT_CHANGED':'INPUT_UNVERIFIED');
      if (a.scoringHash!==b.scoringHash) reasons.add('SCORING_CHANGED');
      // An unqualified single verdict cannot stand in for repeated observations.
      if ((a.planned??a.total)!==(b.planned??b.total)) reasons.add('REPEAT_COUNT_CHANGED');
      if (!reasons.size&&(a.passed==null||b.passed==null)) reasons.add('OUTCOME_UNVERIFIED');
    }
    const bucket=!a?'candidateOnly':!b?'baselineOnly':reasons.has('INPUT_CHANGED')?'inputChanged':
      reasons.size?'unknown':a.passed ? (b.passed?'passing':'regressed') : (b.passed?'fixed':'stillFailing');
    return { id,bucket,before:a??null,after:b??null,paired:!reasons.size,reasons:[...reasons],
      highVariance:Boolean(a?.highVariance || b?.highVariance),disagreement:Boolean(a?.disagreement || b?.disagreement) };
  });
  const paired=cases.filter(c=>c.paired);
  const pairs=key=>paired.map(({before:a,after:b})=>[a[key],b[key]]);
  const statistics={
    binary:mcnemar(pairs('passed')),
    l1:pairedBootstrap(pairs('passRate')),
    passAtK:pairedBootstrap(pairs('passAtK')),
    passHatK:pairedBootstrap(pairs('passHatK')),
    p95Ms:pairedBootstrap(pairs('elapsedMs'),{statistic:'p95'}),
    tokens:pairedBootstrap(pairs('tokens')),
    cost:pairedBootstrap(paired.filter(c=>c.before.currency && c.before.currency===c.after.currency).map(c=>[c.before.cost,c.after.cost])),
  };
  return { cases,statistics };
}
