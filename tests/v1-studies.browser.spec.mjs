import {calibratedExample} from './evaluator-support.mjs';
import {randomUUID} from 'node:crypto';
import {test,expect,apiClient,button,signIn,fits} from './v1-browser.mjs';
import {note,selection} from './study-support.mjs';
import {recorded,ballots} from './generation-support.mjs';

test('a rule flip can be calibrated without changing the original answer',async({page,request})=>{
  const client=await apiClient(request);
  const {doc,rate,original}=await calibratedExample((url,body)=>client(url.slice(1),body),randomUUID());
  await rate({repeat:true},original);
  await signIn(page,'/review?tab=badcases&id='+doc.traceId);
  const panel=page.getByRole('region',{name:'Evaluator reliability'});
  await panel.locator('summary').filter({hasText:'Check calibration'}).click();
  await panel.getByRole('button',{name:'Both pass'}).click();
  await expect(panel.getByRole('status')).toContainText('Conflicts with human rating');
  await fits(page);
});

test('inspect every repetition including both blocked arms',async({page,request})=>{
  const client=await apiClient(request);
  const {doc,change}=recorded({input:randomUUID()});
  await client('traces',doc);
  await signIn(page,'/review?tab=badcases&id='+doc.traceId);
  const panel=page.getByRole('region',{name:'Single-variable experiments'});
  await panel.locator('summary').filter({hasText:'Can this generation be repeated?'}).click();
  for(const [k,v] of Object.entries(change.pair.output)){
    delete v.text;delete v.checks;v.status='blocked';v.reason=k.toUpperCase()+'_STOP';
  }
  const file={scope:'raw',slot:1,repeat:3,pair:change.pair};
  await panel.getByLabel('Import a repeat pair').setInputFiles({name:'pair.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(file))});
  await expect(panel.getByText(/CONTROL_STOP/)).toBeVisible();
  await expect(panel.getByText(/VARIANT_STOP/)).toBeVisible();
  await fits(page);
});

test('compare a re-rated candidate and request blinded human review',async({page,request})=>{
  const client=await apiClient(request);
  const input=randomUUID();
  const {doc,original,variant}=recorded({input,prefix:''});
  await client('traces',doc);
  const before=await client('detection/'+doc.traceId+'/panel',ballots(original,[[0,2],[0,2]],input));
  await signIn(page,'/review?tab=badcases&id='+doc.traceId);
  const panel=page.getByRole('region',{name:'Semantic rechecks'});
  const file={source:{archive:{input:before.input,text:variant,receipt:randomUUID(),model:'candidate'}},
    panel:ballots(variant,undefined,input)};
  await panel.getByLabel('Import candidate and two ratings').setInputFiles({name:'review.json',
    mimeType:'application/json',buffer:Buffer.from(JSON.stringify(file))});
  await panel.locator('summary').filter({hasText:'Archived candidate'}).click();
  await expect(panel.getByText('Candidate · unsent')).toBeVisible();
  await panel.getByRole('button',{name:'Send for two blind reviews'}).click();
  await expect(panel.getByRole('status')).toContainText('Awaiting two reviewers');
  await fits(page);
});

test('an isolated generation probe shows the actual control separately from an unsent variant',async({page,request})=>{
  const client=await apiClient(request);
  const {doc,change,variant}=recorded({input:randomUUID()});
  await client('traces',doc);
  await signIn(page,'/review?tab=badcases&id='+doc.traceId);
  const panel=page.getByRole('region',{name:'Single-variable experiments'});
  await panel.getByText('Verify a generation step').click();
  await panel.getByLabel('Generation evidence file').setInputFiles({name:'study.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(change))});
  await panel.locator('summary').filter({hasText:'Local field effect reproduced'}).click();
  await expect(panel.getByText(variant,{exact:true})).toBeVisible();
  await expect(panel.getByText(/Repeat under original conditions/)).toBeVisible();
  await fits(page);
});

for(const legacy of [false,true]){
  test(legacy?'historical match shows missing source ID':'explicit selection displays source ID',async({page,request})=>{
    const client=await apiClient(request);
    const d=selection();
    if(legacy){
      delete d.spans[0].metadata.requestTrace.lineage;
      delete d.spans[2].input.selectionId;
      d.spans[3].input.evidence=['y'];
    }
    await client('traces',d);
    await signIn(page,'/review?tab=badcases&id='+d.traceId);
    const line=page.locator('p').filter({hasText:'Selection to model input'});
    await expect(line).toContainText(legacy?'Content match only':'Explicit source ID');
    await expect(line).toContainText(d.spans[1].spanId);
    await fits(page);
  });
}

test('inspect downstream variant and repeat one edit without changing the delivered trace',async({page,request})=>{
  const client=await apiClient(request);
  const doc=note('1.0.0',{example:randomUUID(),cohort:randomUUID()});
  await client('traces',doc);
  await signIn(page,'/review?tab=badcases&id='+doc.traceId);
  const panel=page.getByRole('region',{name:'Single-variable experiments'});
  await panel.locator('summary').filter({hasText:'Local improvement'}).click();
  await expect(panel.getByText('Variant · unsent')).toBeVisible();
  await expect(panel.getByText('River noon',{exact:true})).toBeVisible();
  await panel.getByText('Adjust one variable').click();
  await expect(panel.getByLabel('Experimental limit')).toHaveValue('2');
  await button(panel,'Test in isolation').click();
  await expect(panel.getByRole('status')).toContainText('Identical experiments');
  await expect(panel.getByText('Local improvement')).toHaveCount(1);
  expect((await client('badcases/'+doc.traceId)).output).toBe('noon');
  await fits(page);
});
