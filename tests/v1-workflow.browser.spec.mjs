import { randomUUID } from 'node:crypto';
import { test,expect,button,signIn,fits } from './v1-browser.mjs';
import { withApplication,login,request } from '../scripts/test-helpers.mjs';

test('one application shell handles deep links, switching roles, language and the old query parameter',async({page})=>{
  await signIn(page,'/traces?legacy=1');
  for(const [route,title] of [['datasets','Datasets'],['experiments','Experiments'],['review','Review & Align'],
    ['rollout','Rollout'],['sandbox','Sandbox'],['traces','Traces']]){
    await page.goto('/'+route);
    await expect(page.getByRole('heading',{name:title,level:1,exact:true})).toBeVisible();
    await fits(page);
  }
  await button(page,'简体中文').click();
  await expect(page.getByRole('heading',{name:'链路观测',level:1})).toBeVisible();
  await button(page,'切换演示账号').click();
  await expect(page).toHaveURL(/\/sandbox$/);
  await expect(page.getByRole('heading',{name:'演练沙箱'})).toBeVisible();
  await page.goto('/experiments');
  await expect(page).toHaveURL(/\/sandbox$/);
  await expect(page.getByRole('link',{name:'灰度发布',includeHidden:true})).toHaveCount(0);
  await button(page,'切换演示账号').click();
  await expect(page).toHaveURL(/\/traces$/);
  await button(page,'English').click();
  await expect(page.getByRole('heading',{name:'Traces',level:1})).toBeVisible();
});

test('recorded task → verified artifact → feedback → current answer → regression and calibration drafts',async({page})=>{
  await withApplication(async({baseUrl})=>{
    const {token}=await login(baseUrl,'admin');
    const api=path=>request(baseUrl,'/api/v1'+path,{token});
    await signIn(page,baseUrl+'/sandbox');
    await button(page,'Run sample').click();
    await button(page,'Confirm and continue').click();
    // The draft can already be previewed while confirmation is pending.
    // Adoption belongs to the final artifact, which replaces the draft.
    await expect(page.getByTestId('sandbox-task').first()).toContainText('Completed');
    await button(page,'Verify & preview').click();
    await expect(page.getByRole('dialog')).toContainText('500');
    await button(page,'Adopt artifact').click();
    await expect(page.getByRole('dialog')).toContainText('Adopted');
    await page.keyboard.press('Escape');
    await page.getByLabel('Feedback',{exact:true}).fill('Add a clear acceptance test.');
    await button(page,'Improve').click();
    await expect(page.getByText('Feedback queued for review')).toBeVisible();
    await page.goto(baseUrl+'/review');
    await expect(page.locator('[data-answer]')).toContainText('方案终稿');
    await expect(page.getByTestId('conversation')).toContainText('上限 500');
    await page.keyboard.press('5');await page.keyboard.press('c');
    await page.getByLabel('Reason',{exact:true}).fill('Acceptance test missing');
    await page.getByLabel('Check phrase').fill('501 个');
    await page.getByLabel('Corrected response').fill('上限为 500 个。上传 501 个时提示分批上传。');
    await expect(page.getByTestId('red-green')).toContainText('Correction passed');
    await button(page,/Submit and continue/).click();
    await expect(page.getByText('No reviews pending')).toBeVisible();
    const [item]=(await api('/review/results')).items;
    const regression=(await api('/datasets/'+item.regressionSet+'/items')).items[0];
    const label=(await api('/datasets/'+item.calibrationSet+'/items')).items[0];
    expect(regression.tddStatus).toBe('verified_red_green');
    expect(regression.expected.decisionId).toBe(label.expected.decisionId);
    expect(label.expected.humanPass).toBe(false);
    expect(label.sourceTraceId).toBe(regression.sourceTraceId);
    const trace=await api('/traces/'+label.sourceTraceId);
    expect(trace.scores.some(s=>s.source==='human'&&s.label==='fail')).toBe(true);
    await button(page,'Results').click();
    await page.locator('summary').filter({hasText:'上限 500'}).click();
    await button(page,'Regression case').click();
    await expect(page.getByLabel('Corrected response')).toHaveValue(regression.expected.correctedOutput);
    await fits(page);
  });
});

test('the completion stream cannot enable duplicate feedback during a pending state refresh',async({page})=>{
  await withApplication(async({baseUrl})=>{
    await signIn(page,baseUrl+'/sandbox','alice');
    await button(page,'Run sample').click();
    const task=page.getByTestId('sandbox-task');
    await expect(task).toContainText('Awaiting confirmation');
    const pending=Promise.withResolvers(),seen=Promise.withResolvers();
    let calls=0;
    page.on('request',req=>{if(req.url().endsWith('/tasks/feedback')&&req.method()==='POST')calls++;});
    await page.route('**/state?**',async route=>{
      seen.resolve();await pending.promise;await route.continue();
    },{times:1});
    try{
      await button(page,'Confirm and continue').click();
      await seen.promise;
      await expect(task).toContainText('Completed');
      await expect(button(page,'Improve')).toBeDisabled();
      await expect(button(page,'Helpful')).toBeDisabled();
      await expect(button(page,'New session')).toBeDisabled();
      expect(calls).toBe(0);
    }finally{pending.resolve();}
    await button(page,'Improve').click();
    await expect(page.getByText('Feedback queued for review')).toBeVisible();
    expect(calls).toBe(1);
  });
});

test('session finder requests only this owner’s matching page, including a session created in a second tab',async({page})=>{
  await withApplication(async({baseUrl})=>{
    await signIn(page,baseUrl+'/sandbox','alice');
    const name='Search '+randomUUID().slice(-9);
    const tokens=await Promise.all(['alice','bob'].map(async name=>(await login(baseUrl,name)).token));
    for(const token of tokens)await request(baseUrl,'/sessions',{token,method:'POST',body:{name},status:201});
    await button(page,'Session history').click();
    const dialog=page.getByRole('dialog');
    const response=page.waitForResponse(r=>new URL(r.url()).searchParams.get('q')===name);
    await dialog.getByLabel('Search sessions').fill(name);
    const result=await (await response).json();
    expect(result.total).toBe(1);expect(result.limit).toBe(12);
    await button(dialog,new RegExp(name)).click();
    await expect(page).toHaveURL(new RegExp(result.sessions[0].id));
    await expect(page.getByText('Start a new chat')).toBeVisible();
    await fits(page);
  });
});

test('a request without a recording fails visibly and stays isolated from another developer',async({page})=>{
  await withApplication(async({baseUrl})=>{
    await signIn(page,baseUrl+'/sandbox','alice');
    await page.getByLabel('Message',{exact:true}).fill('Not a known recorded task.');
    await button(page,'Send').click();
    await expect(page.getByTestId('sandbox-task')).toContainText('No recording matches');
    await expect(button(page,'Verify & preview')).toHaveCount(0);
    const id=new URL(page.url()).searchParams.get('thread');
    const {token}=await login(baseUrl,'bob');
    const isolated=await fetch(baseUrl+'/state?threadId='+id,{headers:{authorization:'Bearer '+token}});
    expect([403,404]).toContain(isolated.status);
    const traces=await request(baseUrl,'/api/v1/traces',{token});
    expect(traces.total).toBe(0);
    await fits(page);
  });
});
