import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { withApplication, login, request } from '../scripts/test-helpers.mjs';
import { test, expect, signIn, button, fits } from './v1-browser.mjs';
import { withJudgeFixture } from './judge-protocol.mjs';

// Each review suite needs its own queue. A developer running another test
// must not have to review a particular number of preexisting entries.
async function isolated(run) {
  await withApplication(async({baseUrl,dataDir})=>{
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    db.prepare("UPDATE users SET role='reviewer' WHERE username='bob'").run();
    const {token}=await login(baseUrl,'admin');
    const api=(path,body,method=body?'POST':'GET')=>request(baseUrl,'/api/v1'+path,{token,body,method});
    const trace=(id,input,output)=>api('/traces',{traceId:id,spanId:'s',model:'hidden-model',
      input,output,metadata:{score:'hidden-score',tags:['hidden-owner']},scores:[{name:'hidden-grade',value:0}]});
    const queue=(traceId,otherTraceId)=>api('/review/queue',{traceId,otherTraceId});
    try {await run({baseUrl,api,trace,queue,db});} finally {db.close();}
  });
}
const note=page=>page.getByLabel('Reason',{exact:true});

test('blind keyboard review serializes draft saves and undoes a verified regression with its human scores',async({page})=>{
  await isolated(async({baseUrl,api,trace,queue})=>{
    await trace('hidden-one','When?','Maybe tomorrow');
    await trace('hidden-two','Where?','In the library');
    await queue('hidden-one');await queue('hidden-two');
    await signIn(page,baseUrl+'/review');
    const answer=page.locator('[data-answer]').first();
    await expect(answer).toHaveText('Maybe tomorrow');
    await page.keyboard.press('n');await page.keyboard.press('1');await page.keyboard.press('c');
    await expect(note(page)).toBeFocused();
    await note(page).fill('Give the calendar date');
    await page.keyboard.press('Escape');
    await page.keyboard.press('j');
    await expect(answer).toHaveText('In the library');
    await expect(note(page)).toHaveValue('');
    await page.keyboard.press('k');
    await expect(note(page)).toHaveValue('Give the calendar date');
    await expect(button(page,'Fail')).toHaveAttribute('aria-pressed','true');
    await answer.evaluate(node=>{
      const range=document.createRange();range.selectNodeContents(node);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    await button(page,'Quote selection').click();
    await expect(page.locator('q')).toHaveText('Maybe tomorrow');
    await page.getByLabel('Check phrase').fill('May 12');
    await page.getByLabel('Corrected response').fill('Not a date');
    await expect(page.getByTestId('red-green')).toContainText('Correction failed');
    await expect(button(page,/Submit and continue/)).toBeDisabled();
    await page.getByLabel('Corrected response').fill('May 12');
    await expect(page.getByTestId('red-green')).toContainText('Correction passed');
    await expect(page.getByTestId('red-green')).toContainText('Original caught');
    await page.keyboard.press('Control+Enter');
    await expect(answer).toHaveText('In the library');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const results=await api('/review/results');
    expect(results.items[0].data.fields.quote).toBe('Maybe tomorrow');
    const draft='/datasets/'+results.items[0].regressionSet+'/items';
    expect((await api(draft)).items[0].tddStatus).toBe('verified_red_green');
    await button(page,'Undo').click();
    await expect(answer).toHaveText('Maybe tomorrow');
    expect((await api('/review/results')).total).toBe(0);
    expect((await api(draft)).total).toBe(0);
    await page.keyboard.press('y');await page.keyboard.press('c');
    await note(page).fill('Accepted after a second look');
    await page.keyboard.press('Meta+Enter');
    await expect(answer).toHaveText('In the library');
    await button(page,'Results').click();
    await page.locator('summary').filter({hasText:'When?'}).click();
    await expect(page.getByText('Accepted after a second look',{exact:false})).toBeVisible();
    await expect(button(page,'Calibration sample')).toBeVisible();
    await button(page,'Source trace').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await fits(page);
  });
});

test('independent reviewer cannot see an answer key or first judgment and can compare a pair and abstention',async({page})=>{
  await isolated(async({baseUrl,api,trace,queue,db})=>{
    await trace('hidden-primary','Question one','Answered');
    await trace('hidden-left','Question two','First version');await trace('hidden-right','Question two','Second version');
    await trace('hidden-empty','Question three',{messages:[{role:'user',content:'Question three'}]});
    const item='/review/queue/'+(await queue('hidden-primary')).id;
    const {revision,binding}=await api(item);
    const decision=await api(item+'/submit',{revision,binding,fields:{verdict:'pass',note:'hidden-first-label'}});
    db.prepare('UPDATE review_decisions SET updated_ms=updated_ms-5100 WHERE id=?').run(decision.id);
    await queue('hidden-left','hidden-right');await queue('hidden-empty');
    const paths=new Set();
    page.on('request',req=>{const path=new URL(req.url()).pathname;if(path.startsWith('/api/v1/'))paths.add(path);});
    await signIn(page,baseUrl+'/review?tab=align','bob');
    await expect(page.getByText('Independent review',{exact:true})).toBeVisible();
    await expect(page.locator('main')).not.toContainText('hidden-');
    await expect(button(page,'Judge alignment')).toHaveCount(0);
    await page.keyboard.press('n');await page.keyboard.press('c');
    await note(page).fill('The answer is incomplete.');
    await expect(page.getByLabel('Check phrase')).toHaveCount(0);
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('[data-answer]')).toHaveCount(2);
    const ordered=await page.locator('[data-answer]').allTextContents();
    expect(ordered.slice().sort()).toEqual(['First version','Second version']);
    await page.reload();
    await expect(page.locator('[data-answer]')).toHaveText(ordered);
    await page.keyboard.press('a');await page.keyboard.press('c');
    await note(page).fill('A is clearer');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('No reply this turn')).toBeVisible();
    expect([...paths].every(path=>path.startsWith('/api/v1/review/queue'))).toBe(true);
    expect((await api('/review/results')).items.some(row=>row.reviewStatus==='disputed')).toBe(true);
    expect((await api('/review/results')).items[0].verdict).toBe('A');
    await fits(page);
  });
});

test('adding a category resets only the stable window and the next case uses its new keyboard shortcut',async({page})=>{
  await isolated(async({baseUrl,api,trace,queue})=>{
    await trace('one','First?','Yes');await trace('two','Next?','No');
    await queue('one');await queue('two');
    await signIn(page,baseUrl+'/review');
    await button(page,'Pass').click();await note(page).fill('Accepted');
    await button(page,/Submit and continue/).click();
    await expect(page.locator('[data-answer]')).toHaveText('No');
    await button(page,'Taxonomy').click();
    const stable=page.getByRole('progressbar',{name:'Stable labels'});
    await expect(stable).toHaveAttribute('value','1');
    await button(page,'New category').click();
    await page.getByLabel('Category name').fill('Missing context');
    await page.getByLabel('When to use it and exceptions').fill('Known constraints were ignored.');
    await button(page,'Save category').click();
    await expect(stable).toHaveAttribute('value','0');
    await expect(page.getByRole('progressbar',{name:'Reviews'})).toHaveAttribute('value','1');
    expect((await api('/taxonomy')).items[5].id).toBe('F6');
    await button(page,'Queue').click();
    await expect(button(page,'Fail')).toBeVisible();
    await page.keyboard.press('6');
    await expect(button(page,/F6.*Missing context/)).toHaveAttribute('aria-pressed','true');
    await expect(page.getByText('Known constraints were ignored.')).toBeVisible();
    await fits(page);
  });
});


test('only Train/Dev examples can be selected and FP/FN drilldowns preserve verified observations',async({page})=>{
  await isolated(async({baseUrl,api})=>{
    const ds=await api('/datasets',{name:'Judgments',kind:'calibration'});
    const items='/datasets/'+ds.id+'/items';
    const expected={humanPass:true,candidateOutput:'A direct answer'};
    await api(items,{itemKey:'test-only',input:'Protected input',split:'test',expected});
    await api(items,{itemKey:'overlap',input:' protected  INPUT ',split:'dev',expected});
    const train=await api(items,{itemKey:'example-pick',input:'Allowed input',split:'train',expected});
    await signIn(page,baseUrl+'/review?tab=align');
    await button(page,'New judge').click();
    const modal=page.getByRole('dialog');
    await modal.getByLabel('Judge name').fill('Clarity');
    await modal.getByRole('textbox',{name:'Rubric',exact:true}).fill('Answer the stated question.');
    await expect(modal.getByLabel('overlap')).toBeDisabled();
    await expect(modal).not.toContainText('test-only');
    await button(modal,'Train').click();
    await modal.getByLabel('example-pick').check();
    await button(modal,'Save rubric').click();
    await expect(button(page,'Re-evaluate on server')).toBeDisabled();
    const item=(await api('/evaluators')).items[0];
    expect(item.config.fewShotIds).toEqual([train.id]);
    const observations=Array.from({length:50},(_,i)=>({id:'c-'+i,humanPass:i<25,judgePass:i>0&&i<=25,
      input:'Question '+i,candidateOutput:'An answer '+i,evidenceQuotes:['answer '+i],note:'Reviewer note '+i}));
    await button(page,'Import results').click();
    await modal.getByLabel('Calibration JSON').fill(JSON.stringify({observations}));
    await button(modal,'Import results').click();
    await expect(button(page,'Publish judge')).toBeDisabled();
    await expect(page.getByText('96%',{exact:true})).toHaveCount(2);
    await expect(page.getByText('0.92',{exact:true})).toBeVisible();
    await expect(page.getByText('Diagnostic only',{exact:true})).toBeVisible();
    await button(page,/FP .*False positive/).click();
    await expect(page.getByText('Reviewer note 25')).toBeVisible();
    await expect(page.locator('q')).toHaveText('answer 25');
    await button(page,/FN .*False negative/).click();
    await expect(page.getByText('Reviewer note 0')).toBeVisible();
    await expect(page.locator('q')).toHaveText('answer 0');
    await expect(page.getByText('Reviewer note 25')).toHaveCount(0);
    await button(page,'Edit rubric').click();
    await modal.getByRole('textbox',{name:'Rubric',exact:true}).fill('Explain the limit.');
    await button(modal,'Save rubric').click();
    await expect(page.getByText('Older rubric')).toBeVisible();
    expect((await api('/evaluators')).items[0].revision).toBe(2);
    await fits(page);
  });
});

// Exercise the full publication wiring in an isolated protocol fixture.
// The local server double does not produce real model evidence.
test('a configured protocol double scores both orders and publication clears only the calibration prerequisite',async({page})=>{
  test.setTimeout(60000);
  await withJudgeFixture(async({baseUrl,admin,accounts,env,calls,release})=>{
    await admin('/evaluators',{name:'Clarity',rubric:'Answer the stated question.'});
    await page.goto(baseUrl+'/review?tab=align&lang=en');
    await page.locator('input[autocomplete=username]').fill(accounts[0].username);
    await page.locator('input[type=password]').fill(accounts[0].password);
    await button(page,'Sign in').click();
    await button(page,'Re-evaluate on server').click();
    const modal=page.getByRole('dialog');
    await expect(modal.getByLabel('Split')).toHaveValue('test');
    await expect(modal).toContainText('50 / 100');
    const capture=page.waitForRequest(r=>r.url().endsWith('/calibrate')&&r.method()==='POST');
    await button(modal,'Start re-evaluation').click();
    expect(Object.keys((await capture).postDataJSON()).sort()).toEqual(['revision','split','versionId']);
    await expect(page.getByText('Evaluation running')).toBeVisible();
    await expect(button(page,'Re-evaluate on server')).toBeDisabled();
    release();
    await expect(button(page,'Publish judge')).toBeEnabled({timeout:20000});
    expect(calls).toHaveLength(100);
    expect(await page.content()).not.toContain(env.EVAL_JUDGE_API_KEY);
    await button(page,'Publish judge').click();
    await expect(page.getByText('L2 calibration cleared')).toBeVisible();
    // The gates endpoint also runs the bundled meta-evaluation. Wait for
    // its response before starting the UI visibility assertion.
    const refresh=page.waitForResponse(r=>r.url()===baseUrl+'/api/v1/experiments/gates'&&r.request().method()==='GET');
    await button(page,'View gates').click();
    expect((await refresh).status()).toBe(200);
    await expect(page.getByText('Published',{exact:true})).toBeVisible();
    await expect(button(page,'Run L2')).toBeDisabled();
    const gates=await admin('/experiments/gates');
    expect(gates.calibration.available).toBe(true);
    expect(gates.capabilities.L2.reasonCodes).toContain('LIVE_BASELINE_REQUIRED');
    await fits(page);
  });
});
