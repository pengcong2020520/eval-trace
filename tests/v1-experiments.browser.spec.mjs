import { randomUUID } from 'node:crypto';
import { readFile,mkdtemp,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApplication } from '../app/server/application.mjs';
import { createEvaluationJobs } from '../app/server/evaluation-jobs.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { login,request } from '../scripts/test-helpers.mjs';
import { test, expect, button, signIn, apiClient, fits } from './v1-browser.mjs';

test('a saved case runs red and green, freezes, exports, survives a draft edit and drives repeated isolated runs',async({page,request})=>{
  test.setTimeout(60000);
  const label='New '+randomUUID().slice(0,8),api=await apiClient(request);
  await signIn(page,'/datasets');
  await button(page,'New dataset').click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Name',{exact:true}).fill(label);
  await button(dialog,'Create').click();
  await button(page,'New case').click();
  await page.getByLabel('Case key',{exact:true}).fill('case-1');
  await button(page,'Use runnable replay example').click();
  const result=page.getByTestId('red-green');
  await expect(result).toContainText('Original caught');await expect(result).toContainText('Correction passed');
  await page.getByLabel('Corrected response').fill('bad answer');
  await expect(result).toContainText('Correction failed');
  await page.getByLabel('Corrected response').fill('500 files');
  await expect(result).toContainText('Correction passed');
  await button(page,'Save case').click();
  await expect(page.getByText('Verified',{exact:true})).toBeVisible();
  await button(page,'Publish snapshot').click();
  await dialog.getByLabel('Version notes').fill('v1 sample');
  await button(dialog,'Publish').click();
  await expect(page.getByText('Read-only snapshot v1')).toBeVisible();
  const url=page.url(),id=new URL(url).searchParams.get('dataset');
  await button(page,/case-1/).click();
  await expect(page.getByLabel('User input')).toHaveAttribute('readonly','');
  await expect(button(page,'Save case')).toHaveCount(0);
  const event=page.waitForEvent('download');await button(page,'Export JSONL').click();
  const row=JSON.parse(await readFile(await (await event).path(),'utf8'));
  expect(row.itemKey).toBe('case-1');
  expect(row.expected.correctedOutput).toBe('500 files');
  await button(page,'Back to draft').click();
  await button(page,/case-1/).click();
  await page.getByLabel('Corrected response').fill('updated 500');
  await expect(result).toContainText('Correction passed');
  await button(page,'Save case').click();
  await expect(result).toHaveCount(0);
  await button(page,'Import').click();
  await dialog.getByLabel('JSONL').fill(JSON.stringify({itemKey:'check-dev',input:'draft 2',split:'dev'}));
  await button(dialog,'Import').click();
  await expect(dialog).toHaveCount(0);
  await expect(button(page,/check-dev/)).toBeVisible();
  await page.getByRole('combobox',{name:'Filter split'}).selectOption('dev');
  await expect(button(page,/check-dev/)).toBeVisible();
  await expect(button(page,/case-1/)).toHaveCount(0);
  const current=(await api('datasets/'+id+'/items')).items.find(entry=>entry.itemKey==='case-1');
  expect(current.expected.correctedOutput).toBe('updated 500');
  await fits(page);
  for(const name of ['First','Second']){
    await page.goto(url);
    await button(page,'Run experiment').click();
    await dialog.getByLabel('Run name').fill(name+label);
    await dialog.getByLabel('Repeats per case').fill('2');
    await button(dialog,'Start run').click();
    const entry=page.getByTestId('expanded-run');
    await expect(entry).toContainText('L1 passed 2 / 2',{timeout:15000});
    await expect(entry).toContainText('pass^2 · 100%');
    await expect(entry.getByRole('link',{name:/Spans/})).toBeVisible();
    await fits(page);
  }
  await page.locator('article').filter({hasText:'First'+label}).getByRole('button',{name:'Set baseline',exact:true}).first().click();
  await page.locator('article').filter({hasText:'Second'+label}).getByRole('button',{name:'Compare',exact:true}).click();
  await expect(page.getByTestId('stats-l1')).toBeVisible();
  await expect(page.getByText('Too few pairs').first()).toBeVisible();
  await fits(page);
});

test('filter regressions, inspect paired statistics and folded role output, then follow the precise trace',async({page,request})=>{
  const api=await apiClient(request);
  const lines='same line\n'.repeat(12);
  const arm=baseline=>({name:baseline?'Before':'After',cases:Array.from({length:22},(_,i)=>({
    id:'case-'+i,input:'prompt-'+i,title:'Answer '+i,
    trials:[0,1].map(turn=>({
      pass:i===0?baseline:i===1?false:i===2?!baseline&&turn===1:!baseline,disagreement:i===3,
      output:lines+(baseline?'OLD':'NEW')+'\n'+lines,elapsedMs:100+turn+i,
      roleSteps:[{role:'writer',output:baseline?'draft one':'draft two'}],
      checks:[{id:'truth',label:'fact check',pass:!baseline}],usage:{inputTokens:20,outputTokens:4,currency:'USD',estimatedCost:.01},
    })),
  }))});
  const result=await api('experiments',{baseline:arm(true),candidate:arm(false)});
  const pair='baseline='+result.baseline.id+'&candidate='+result.candidate.id;
  await signIn(page,'/experiments?'+pair);
  await expect(page.getByText('Significant',{exact:true}).first()).toBeVisible();
  const details=page.getByTestId('stats-l1');await details.locator('summary').click();
  await expect(details).toContainText('Wilson 95%');
  await expect(details).toContainText('Bootstrap 95%');
  await button(page,/High variance 1/).click();
  await expect(button(page,'Answer 2')).toBeVisible();
  await button(page,/Disagreements 1/).click();
  await expect(button(page,'Answer 3')).toBeVisible();
  await button(page,/Regressions 1/).click();
  await expect(button(page,'Answer 0')).toBeVisible();
  await expect(page).toHaveURL(/bucket=regressed/);
  await button(page,'Answer 0').click();
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('fact check');
  const diff=page.getByTestId('output-diff');
  await expect(diff).toContainText('OLD');
  await expect(diff).toContainText('NEW');
  await expect(diff).not.toContainText('same line\nsame line\nsame line');
  const folds=button(diff,/Show unchanged lines/);
  await expect(folds).toHaveCount(2);
  await folds.first().click();
  await expect(folds).toHaveCount(1);
  await dialog.getByLabel('Full output').check();
  await expect(folds).toHaveCount(0);
  await button(dialog,'writer').click();
  await expect(diff).toContainText('draft one');await expect(diff).toContainText('draft two');
  await button(dialog,'Queue blind pair').click();await expect(dialog.getByRole('status')).toContainText(/Queued/);
  await fits(page);
  await dialog.getByRole('link',{name:'View spans'}).last().click();
  await expect(page.getByTestId('waterfall')).toBeVisible();
  await expect(page.getByTestId('node-info')).toContainText('NEW');
  await page.goBack();await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button(page,/Regressions 1/)).toHaveAttribute('aria-pressed','true');
  await fits(page);
});

test('active job refresh keeps the expanded row and stops requesting when all runs are terminal',async({page,request})=>{
  const api=await apiClient(request);
  const pair=await api('experiments',{baseline:{name:'Stable',cases:[{id:'one',input:'hello',pass:true}]},
    candidate:{name:'Live progress',cases:[{id:'one',input:'hello',pass:false}]}});
  const source=await api('experiments'),baseline=source.items.find(i=>i.id===pair.baseline.id),candidate=source.items.find(i=>i.id===pair.candidate.id);
  let polls=0;
  await page.route(/\/api\/v1\/experiments\?/,route=>{
    polls++;
    return route.fulfill({json:{...source,items:[{...candidate,status:polls<2?'running':'completed'},baseline]}});
  });
  await signIn(page,'/experiments?tab=runs&run='+baseline.id);
  const entry=page.getByTestId('expanded-run');
  await expect(entry).toContainText('L1 passed 1 / 1');
  await entry.evaluate(el=>el.setAttribute('data-continuity','same'));
  await expect(page.getByText('Completed',{exact:true})).toHaveCount(2,{timeout:7000});
  await expect(entry).toHaveAttribute('data-continuity','same');
  expect(polls).toBe(2);
  await page.clock.install();
  await page.clock.fastForward(7000);
  await expect(entry).toBeVisible();
  expect(polls).toBe(2);
  await fits(page);
});

test('gate evidence separates replay, meta-eval, live prerequisites and diagnostic Pareto',async({page})=>{
  await signIn(page,'/experiments?tab=gates');
  await expect(page.getByText('Meta-eval',{exact:true})).toBeVisible();
  await expect(button(page,'Calibrate judge')).toBeVisible();
  await expect(button(page,'Run L3')).toBeDisabled();
  const [submitted]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/experiments/gates')&&r.request().method()==='POST'),
    button(page,'Run L1').click(),
  ]);
  expect(submitted.ok()).toBe(true);
  const {id}=await submitted.json();
  // Other workflows may already have contributed verified regression cases.
  const entry=page.locator('details[data-run-id="'+id+'"]');
  await expect(entry.locator('summary')).toContainText('passed · Passed ',{timeout:15000});
  const [,passed,total]=/Passed (\d+) \/ (\d+)/.exec(await entry.locator('summary').innerText());
  expect(Number(total)).toBeGreaterThanOrEqual(6);
  expect(passed).toBe(total);
  await expect(page.getByText('Passed '+passed+' / '+total,{exact:false}).first()).toBeVisible();
  await expect(page.getByText('No live comparison available')).toBeVisible();
  await fits(page);
});

test('a protocol double exercises the live Pareto layout and request and cache counters',async({page})=>{
  const dataDir=await mkdtemp(join(tmpdir(),'pareto-console-'));
  const candidates=[
    {id:'stable',accuracy:.91,coverage:.8,p95LatencyMs:100,costPerValid:.02,currency:'CNY',sampleCount:2,isFrontier:true},
    {id:'candidate',accuracy:.89,coverage:.9,p95LatencyMs:80,costPerValid:.015,currency:'CNY',sampleCount:2,isFrontier:true},
  ];
  const liveRunner={
    preflight:()=>({available:true,source:'live-model',reasonCodes:[],configDigest:'synthetic-pareto-test'}),
    async execute(){
      return {source:'live-model',sampleCount:2,passed:2,failed:0,modelApiCalls:7,nativeModelApiCalls:5,
        judgeApiCalls:2,tokenEfficiency:{cacheHitRate:.25},qualityGate:{passed:true,reasonCodes:[]},releaseGate:{passed:true,reasonCodes:[]},
        pareto:{available:true,source:'live-model',candidates,reasonCodes:[]}};
    },
  };
  const jobs=createEvaluationJobs({dataDir:join(dataDir,'jobs'),listCases:()=>[],liveRunner});
  const app=createApplication({dataDir:join(dataDir,'app'),provider:createReplayProvider(),evaluationJobs:jobs});
  try{
    await app.listen(0);
    const {token}=await login(app.baseUrl,'admin');
    const endpoint='/api/v1/experiments/gates';
    const run=await request(app.baseUrl,endpoint,{token,method:'POST',body:{stage:'L2'}});
    await expect.poll(async()=>(await request(app.baseUrl,endpoint,{token})).runs.find(r=>r.id===run.id)?.status).toBe('passed');
    await signIn(page,app.baseUrl+'/experiments?tab=gates');
    const table=page.getByRole('table').first();
    await expect(table.locator('tbody tr').first().locator('td')).toHaveText(['stable','2','91%','80%','100 ms','CNY 0.02','Frontier']);
    await expect(table.locator('tbody tr').last().locator('td')).toHaveText(['candidate','2','89%','90%','80 ms','CNY 0.015','Frontier']);
    const history=page.locator('details[data-run-id="'+run.id+'"]');
    await history.locator('summary').click();
    for(const text of ['Model calls 7','Agent calls 5','Judge calls 2','Cache hit rate 25%'])await expect(history).toContainText(text);
    await fits(page);
  }finally{await app.close();await jobs.close();await rm(dataDir,{recursive:true,force:true});}
});

test('the import dialog rejects malformed reports and opens a paired comparison from JSON',async({page})=>{
  await signIn(page,'/experiments');
  await button(page,'Import report').click();
  const dialog=page.getByRole('dialog');
  const field=dialog.getByRole('textbox',{name:'Report JSON'});
  await field.fill('{');
  await button(dialog,'Import').click();
  await expect(dialog.getByRole('alert')).toContainText('Invalid JSON');
  const arm=pass=>({name:pass?'New revision':'Earlier revision',cases:[{
    id:'batch',input:'How many?',title:'Import limit',output:pass?'500':'100',pass,
  }]});
  await dialog.getByLabel('Report file').setInputFiles({name:'paired.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({baseline:arm(false),candidate:arm(true)}))});
  await expect(field).toHaveValue(/New revision/);
  await button(dialog,'Import').click();
  await expect(page).toHaveURL(/baseline=.*candidate=/);
  await expect(button(page,'Import limit')).toBeVisible();
  await expect(button(page,/Fixed 1/)).toBeVisible();
  await fits(page);
});

test('missing repeats are excluded from comparison cards and remain inspectable in the drawer',async({page,request})=>{
  const api=await apiClient(request);
  const arm=complete=>({repeat:2,cases:Array.from({length:6},(_,i)=>({
    id:'partial-'+i,input:'request '+i,trials:complete?[{pass:false},{pass:true}]:[{pass:true}],
  }))});
  const pair=await api('experiments',{baseline:arm(true),candidate:arm(false)});
  await signIn(page,'/experiments?baseline='+pair.baseline.id+'&candidate='+pair.candidate.id);
  await expect(page.getByText('Paired cases 0 / 6')).toBeVisible();
  await expect(button(page,/Fixed 0/)).toBeVisible();
  await expect(page.getByText('Significant',{exact:true})).toHaveCount(0);
  await expect(page.getByTestId('stats-l1').locator('..')).toContainText('— → —');
  await button(page,/Unknown 6/).click();
  await button(page,'partial-0').click();
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('Recorded trials differ from the plan');
  await expect(dialog.getByText('Unscored',{exact:true})).toBeVisible();
  await expect(dialog).toContainText('No answers recorded for comparison.');
  // The collapsed evidence panel retains the submitted JSON for diagnostics.
  await expect(dialog).not.toContainText('null',{useInnerText:true});
  await expect(dialog.locator('details[open]')).toHaveCount(0);
  await expect(button(dialog,'Queue blind pair')).toHaveCount(0);
  await dialog.getByLabel('Trial',{exact:true}).selectOption('1');
  await expect(dialog).toContainText('Missing trial');
  await fits(page);
});
