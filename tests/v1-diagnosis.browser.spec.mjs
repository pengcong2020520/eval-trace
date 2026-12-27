import { randomUUID } from 'node:crypto';
import { hash, json } from '../app/core/contracts.mjs';
import { startRequest } from '../app/observability/request-trace.mjs';
import { test, expect, button, signIn, apiClient, fits } from './v1-browser.mjs';

const gates=['L1','L2','L3'].map(layer=>({layer,status:'passed'}));

async function upload(client,series,cohort,trial) {
  const request=startRequest({sessionId:randomUUID(),businessTaskId:randomUUID(),name:'Store enquiry',
    input:'When does the River Street store open?',receiptRequired:true});
  const kept=cohort==='candidate';
  request.record('profile',{output:{facts:['River Street','9 am']}});
  const record={text:kept?'River Street\n9 am':'9 am',ids:kept?['location','time']:['time']};
  const span=request.record('record',{name:'Prepare a note',attributes:{operator:'tail'},input:{limit:kept?2:1,
    items:[{id:'location',text:'River Street'},{id:'time',text:'9 am'}]},output:record});
  const writer=request.record('generate',{output:{text:'today'}});
  const text=record.text+' today';
  request.record('assemble',{input:{recordId:span.spanId,generationId:writer.spanId},output:{text}});
  request.record('policy',{output:{blocked:false}});
  request.record('delivery',{output:{text,status:'sent'}});
  for(const quote of ['9 am today','Missing quote']) request.record('judge',{
    name:'Independent review',attributes:{operator:'blind_review'},output:{quote,
      ratings:['Fit','Facts','Use','Tone','Scope'].map(label=>({label,score:label==='Facts'?1:2})),
      why:'Check the street address.'}
  });
  request.record('assessment',{output:{checks:[{id:'street',dimension:'facts',label:'Include street',passed:true,
      rule:{kind:'retain',value:'River Street'}}]}});
  if (!kept) request.record('annotation',{output:{dimension:'Clarity',verdict:'Incomplete',comment:'No location supplied.'}});
  const evaluation={series,caseId:'Store-9',trial,topic:'Opening hours',cohort,origin:kept?'observed':'reconstructed'};
  const doc=request.finish({total:1,evaluation,output:text,metadata:{gates}});
  await client('traces',doc);
  return {trace:doc.traceId,span:span.spanId};
}

test('topic results, paired chats, cause evidence, replay and a deep link to the original span',async({page,request})=>{
  const series=randomUUID(),client=await apiClient(request);
  let sample;
  for (const trial of [1,2,3]) {
    const row=await upload(client,series,'baseline',trial);
    if (trial===2)sample=row;
    await upload(client,series,'candidate',trial);
  }
  await signIn(page);
  await button(page,'Root causes').click();
  await expect(page.getByRole('heading',{name:'Root cause analysis',exact:true}).first()).toBeVisible();
  const dataset=(await client('diagnostics')).datasets.find(d=>d.series===series);
  await page.getByLabel('Series',{exact:true}).selectOption(dataset.id);
  await expect(page.getByText('100.0%',{exact:true})).toBeVisible();
  await expect(page.getByText('0.0%',{exact:true})).toBeVisible();
  await expect(page.getByText('When does the River Street store open?',{exact:true})).toHaveCount(2);
  await page.getByLabel('Filter issues').selectOption('miss');
  await button(page,'Trial 2').click();
  await page.locator('[data-request="'+sample.trace+'"]').click();
  await expect(page.getByText('No location supplied.')).toBeVisible();
  const evidence=page.getByRole('region',{name:'Blind review evidence'});
  await expect(evidence.getByText('Facts 1')).toBeVisible();
  await expect(evidence.getByText('Check the street address.')).toHaveCount(1);
  await expect(evidence.getByText('Unverified quote or scores')).toBeVisible();
  await expect(page.getByRole('region',{name:'Root cause analysis'}).getByText('Record limit dropped a known fact',{exact:true})).toBeVisible();
  await expect(page.getByText('Passed despite this issue Pre-send check · L1 · L2')).toBeVisible();
  await expect(page.getByRole('spinbutton',{name:'Record limit'})).toHaveValue('2');
  await button(page,'Run replay').click();
  await expect(page.getByText('Step output changed')).toBeVisible();
  await expect(page.getByText(/Original matched.*External calls 0/)).toBeVisible();
  await fits(page);
  await page.reload();
  await expect(page.locator('[data-request="'+sample.trace+'"]')).toHaveAttribute('aria-pressed','true');
  await expect(button(page,'Trial 2')).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Prepare a note',exact:true}).first().click();
  await expect(page).toHaveURL(new RegExp('trace='+sample.trace+'.*span='+sample.span));
  await expect(page.getByLabel('Trace details')).toBeVisible();
  await page.goBack();
  await page.getByLabel('Find a conversation').fill('does not match');
  await expect(page.getByText('No matching conversations')).toBeVisible();
  await button(page,'Clear').click();
  await expect(page.getByText('When does the River Street store open?',{exact:true})).toHaveCount(2);
  await fits(page);
});

test('match repeated inputs and inspect imported model contrasts independently of the original score',async({page,request})=>{
  const client=await apiClient(request),series=randomUUID();
  const model='simulated',attrs={settings:hash('params'),instructions:hash('guide')};
  const source={goal:'concise',facts:['A','B']},evaluator=hash('v1'),label='Keep B';
  for(const trial of [1,2]) {
    const b=startRequest({agentHash:hash('v1'),agentVersion:'1.0',name:'Test',
      sessionId:randomUUID(),input:'List letters',businessTaskId:randomUUID()});
    const text=trial===1?'A':'AB';
    const writer=b.record('generate',{model,attributes:{...attrs,payload:hash(json(source)),receipt:randomUUID()},output:{text}});
    b.record('assemble',{input:{generationId:writer.spanId},output:{text}});
    b.record('delivery',{output:{text,status:'sent'}});
    b.record('assessment',{attributes:{version:evaluator},output:{checks:[{id:'letter',dimension:'facts',
      label,rule:{kind:'retain',value:'B'},passed:true}]}});
    if (trial===1) {
      const row=(goal,pass)=>({model,receipt:randomUUID(),...attrs,evaluator,status:'scored',
        payload:hash(json({...source,goal})),text:pass?'Both A and B':'A alone',checks:[{id:'letter',passed:pass}]});
      for(const baseline of [text,'A alone']){
        b.record('contrast',{attributes:{operator:'paired_generation'},input:{writerId:writer.spanId,
          request:source,field:'goal',replacement:'list all',criteria:['letter'],evaluator},
          output:{control:{...row('concise',false),text:baseline},variant:row('list all',true)}});
      }
    }
    await client('traces',b.finish({output:text,total:1,evaluation:{series,trial,cohort:'test',caseId:'alpha',topic:'letters'}}));
  }
  const dataset=(await client('diagnostics')).datasets.find(d=>d.series===series);
  await signIn(page,'/traces?mode=diagnosis&dataset='+dataset.id);
  await page.getByLabel('Filter issues').selectOption('paired');
  await page.getByText('Paired generation study · Unverified',{exact:true}).click();
  await expect(page.getByText('Baseline mismatch',{exact:true})).toBeVisible();
  await page.getByText('Paired generation study · Only variant passed',{exact:true}).click();
  await expect(page.getByText('Both A and B',{exact:true})).toBeVisible();
  await expect(page.getByText('50.0%',{exact:true})).toBeVisible();
  await fits(page);
  await page.getByLabel('Filter issues').selectOption('matched');
  await button(page,'See trial 2').click();
  await expect(button(page,'Trial 2')).toHaveAttribute('aria-pressed','true');
  await expect(button(page,'See trial 1')).toBeVisible();
  await fits(page);
});

test('triage opens a replayable finding and the exact blind item on both layouts',async({page,request})=>{
  const client=await apiClient(request);
  const {trace,span}=await upload(client,randomUUID(),'baseline',1);
  const item=await client('badcases/'+trace);
  await signIn(page,'/review?tab=badcases&id='+trace);
  await expect(page.getByText('What the gates detected')).toBeVisible();
  await expect(page.getByRole('button',{name:/First observed divergence/})).toBeVisible();
  await expect(page.locator('article strong').filter({hasText:'Local replay · Record limit 1 → 2'})).toBeVisible();
  await expect(page.locator('article').getByText('Record limit dropped a known fact')).toBeVisible();
  await fits(page);
  await button(page,'Inspect span').first().click();
  await expect(page).toHaveURL(new RegExp('span='+span));
  await page.goBack();
  await button(page,'Review case').click();
  await expect.poll(()=>new URL(page.url()).searchParams.get('item')).toBe(item.queueId);
  await expect(page.getByText('9 am today',{exact:true}).first()).toBeVisible();
  await expect(page.getByText('Record limit dropped a known fact')).toHaveCount(0);
  await fits(page);
});

test('an independent check catches an unscored delivered answer without a producer verdict',async({page,request})=>{
  const client=await apiClient(request);
  const record=startRequest({sessionId:randomUUID(),businessTaskId:randomUUID(),name:'Answer',
    input:'When?',agentId:randomUUID(),agentVersion:'1.0.0'});
  record.record('delivery',{output:{status:'sent',text:'Later'}});
  await client('traces',record.finish({total:1,metadata:{gates},output:'Later'}));
  await signIn(page,'/review?tab=badcases&id='+record.traceId);
  await expect(page.getByText(/Session has no business assessment/)).toBeVisible();
  await page.locator('summary').filter({hasText:'Independent review and checks'}).click();
  await page.getByLabel('Check name',{exact:true}).fill('Check that a date is given');
  await page.getByLabel('Phrase',{exact:true}).fill('Friday');
  await button(page,'Save and scan').click();
  await expect(page.locator('article').getByText('Independent rule · Failed')).toBeVisible();
  await expect(page.locator('article').getByText('Missed by both gates')).toBeVisible();
  await fits(page);
});

test('an issue can be claimed without changing the blind vote or the evidence',async({page,request})=>{
  const client=await apiClient(request);
  const {trace}=await upload(client,randomUUID(),'baseline',1);
  const record=await client('badcases/'+trace);
  await signIn(page,'/review?tab=badcases&issue='+record.issueId+'&id='+trace);
  const claim=button(page,'Claim issue');
  // Every test uses a unique series but the cause can already have an owner.
  await expect(page.getByText(/Priority score.*Severity/)).toBeVisible();
  if(await claim.isVisible())await claim.click();
  await expect(button(page,'Release issue')).toBeVisible();
  await expect(button(page,'Review case')).toBeVisible();
  await fits(page);
  await button(page,'Release issue').click();
  await expect(claim).toBeVisible();
});
