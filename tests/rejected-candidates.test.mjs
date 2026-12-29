import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { validateDataset } from '../app/eval/dataset.mjs';
import { compareVariants } from '../app/scripts/eval-compare.mjs';
import { upgradePacks } from '../app/scripts/eval-pack-upgrade.mjs';

const metadata = { packId:'example', packVersion:'1', nodeId:'review', roleId:'writer', reason:'Incorrect limit' };
const checks = [{ id:'length', type:'lengthRange', min:20 }];
const basic = { id:'quality', prompt:'State the batch limit.', l1Assertions:{ expectedStatus:'completed', checks } };
const pending = { ...basic, source:'crewos-candidate', metadata:{ ...metadata, ruleStatus:'needs_manual_rule' } };
const correction = { ...basic, source:'crewos-candidate', metadata:{ ...metadata, ruleStatus:'explicit_correction' },
  l1Assertions:{ checks:[...checks, { id:'required', type:'regexInclude',target:'document',pattern:'500 files' },
    { id:'forbidden',type:'regexExclude',target:'all',pattern:'100 files' }] } };
const missing = { code:'EVAL_BUSINESS_RULE_REQUIRED' };

test('unreviewed rejection candidates stay out of pass and fail counts until a business rule exists', () => {
  for (const row of [pending, { ...basic,metadata }, { ...correction,l1Assertions:basic.l1Assertions },
    { ...correction,assertionSpec:basic.l1Assertions }, { ...correction,metadata:pending.metadata }]) {
    assert.throws(()=>validateDataset([row]),missing);
  }
  assert.equal(validateDataset([basic]).length,1);
  const valid=validateDataset([correction]);
  assert.equal(valid.length,1);
  assert.deepEqual(valid[0].metadata,{ruleStatus:'explicit_correction'});
  assert.equal(valid[0].source,'crewos-candidate');
  assert.ok(!JSON.stringify(valid).includes(metadata.reason));
  for (const override of [{target:'reply'},{pattern:''},{patterns:[],pattern:undefined}]) {
    const bad=structuredClone(correction);
    Object.assign(bad.l1Assertions.checks[1],override);
    assert.throws(()=>validateDataset([bad]),missing);
  }
  assert.throws(()=>validateDataset([correction],{ mode:'live' }),{code:'EVAL_DATASET_PROVENANCE_REQUIRED'});
  assert.equal(validateDataset([{ ...basic, source:'human-reviewed', metadata:{ reason:'style' } }]).length,1);
});

test('both command paths stop before starting any provider on an unresolved rejection', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'candidate-guard-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const datasetFile=join(dir,'cases.jsonl');
  await writeFile(datasetFile,JSON.stringify(pending)+'\n');
  let calls=0;
  await assert.rejects(compareVariants({single:true,datasetFile,providerFactory:()=>{calls++;throw Error('unexpected provider');}}),missing);
  assert.equal(calls,0);
  await assert.rejects(upgradePacks({baselineDir:dir,candidateDir:dir,datasetFile}),missing);
  await writeFile(datasetFile,JSON.stringify(correction)+'\n');
  const review={code:'EVAL_DATASET_PROVENANCE_REQUIRED'};
  await assert.rejects(compareVariants({single:true,datasetFile,providerName:'native',
    providerFactory:()=>{calls++;throw Error('unexpected provider');}}),review);
  assert.equal(calls,0);
  await assert.rejects(upgradePacks({baselineDir:dir,candidateDir:dir,datasetFile,providerName:'native'}),review);
});
