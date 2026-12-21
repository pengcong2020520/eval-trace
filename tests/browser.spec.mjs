import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('local admin pages prefill the demo login without submitting or overriding user input',async ({page})=>{
  const username=page.locator('#login [autocomplete=username]');
  const password=page.locator('#login [autocomplete=current-password]');
  let submissions=0;
  page.on('request',req=>{if(req.url().endsWith('/auth/login')) submissions++;});
  for(const path of ['/review','/ops#traces']){
    await page.goto(path);
    await expect(username).toHaveValue('admin');
    await expect(password).toHaveValue('local-demo');
    await expect(password).toHaveAttribute('type','password');
  }
  expect(submissions).toBe(0);
  await page.getByRole('button',{name:'登录运营台'}).click();
  await expect(page.locator('#logout')).toBeVisible();
  await page.locator('#logout').click();
  await expect(password).toHaveValue('local-demo');
  expect(submissions).toBe(1);

  const pending=page.waitForRequest('**/health');
  let resume;
  const hold=new Promise(resolve=>{resume=resolve;});
  await page.route('**/health',async route=>{await hold;await route.continue();});
  await page.goto('/ops',{waitUntil:'domcontentloaded'});
  await pending;
  // A password manager can populate the form before the auth panel is shown.
  await username.evaluate(field=>{field.value='another-account';});
  resume();
  await expect(page.locator('#demo')).toBeVisible();
  await expect(username).toHaveValue('another-account');
  await expect(password).toHaveValue('');
});

test('preprovisioned admin pages do not prefill demo credentials',async ({page})=>{
  await page.route('**/health',route=>route.fulfill({json:{authMode:'preprovisioned'}}));
  for(const path of ['/review','/ops']){
    await page.goto(path);
    await expect(page.locator('#login')).toBeVisible();
    await expect(page.locator('#demo')).toBeHidden();
    await expect(page.locator('#login [autocomplete=username]')).toHaveValue('');
    await expect(page.locator('#login [autocomplete=current-password]')).toHaveValue('');
  }
});

test('Pi trace links open the selected turn and keep Wiki citations separate from blocked drafts', async ({page})=>{
  const traceId='pi-trace-fixture',event='fixture-event';
  const rows=[{id:traceId,event,route:'wiki',tools:1,version:'1.3.0',signals:['draft_blocked'],platform:'douyin'}];
  const observed={code:'draft_blocked',stage:'policy',attempt:1,rule:'UNSUPPORTED_QUOTE'};
  const pipeline={route:'wiki',source:'recorded',delivery:'sent',facts:1,recalled:0,
    spans:[{stage:'policy',offsetMs:110,durationMs:3,status:'blocked',rule:observed.rule}],
    findings:[observed],context:[{title:'示例',page:'p-'+'1'.repeat(20),cited:true}]};
  await page.route('**/admin/ops/traces?view=quality',route=>route.fulfill({json:{rows}}));
  await page.route('**/admin/ops/trace?*',route=>route.fulfill({json:{traceId,messages:[],
    attribution:{findings:[{code:observed.code,refs:[event],observed,basis:'observed'}]},
    events:[{id:event,kind:'agent.decided'}],steps:[{eventId:event,pipeline}]}}));
  await page.goto('/ops?trace='+traceId+'&event='+event+'#traces');
  await page.locator('#demo').click();
  const drawer=page.locator('#traceBody');
  await expect(drawer.locator('.active .pi-waterfall')).toContainText('UNSUPPORTED_QUOTE');
  await expect(drawer.getByRole('link')).toHaveAttribute('href','/knowledge?wiki=p-'+'1'.repeat(20));
  await page.getByText('归因线索',{exact:true}).click();
  await drawer.getByText('定位 '+event).click();
  await expect(drawer.locator('.active .pi-source')).toContainText('已引用');
  await page.keyboard.press('Escape');
  await page.getByLabel('全部状态').selectOption('retrieval');
  await expect(page.getByText('没有匹配的记录',{exact:false})).toBeVisible();
  await page.getByLabel('全部状态').selectOption('draft_blocked');
  await expect(page.getByText('查看链路 →')).toBeVisible();
});

test('Trace puts the actual question and receipt first, separates gates and follows a Wiki span link',async({page})=>{
  const traceId='b'.repeat(32),event='event-7',node='c'.repeat(16);
  const quality={question:'午饭没胃口',answer:'可以分开记录。',delivery:'sent',l1:true,l2:'review',trials:1,successes:1,ids:[node],selected:1,cited:1};
  const rows=[{id:traceId,event,step:1,version:'1.4.2',quality,platform:'douyin',route:'wiki',tools:1}];
  const inspection={...quality,inputKind:'post',coverage:{supported:1,total:1},receipt:'sent',sourceIds:['original'],root:'r',
    nodes:[{stage:'lookup',spanId:node,parentSpanId:'r',source:'recorded',durationMs:5}]};
  const pipeline={route:'wiki',query:'胃口 饮食',audit:{selected:1,terms:[],candidates:[],scored:9},delivery:'sent',
    context:[{id:'one',title:'饮食习惯',excerpt:'胃口好不好',cited:true}],findings:[],spans:[]};
  const gates={l1:{passed:true,checks:[{id:'no-pressure',passed:true}],reasons:[]},
    l2:{status:'review',total:1,full:0,disputed:[]},l3:{trials:1,successes:1,missing:2}};
  const diagnostics=[{model:'fixture',criteria:[{id:'helpfulness',score:0.5,reason:'还需要说明怎么记',refs:['sent']}]}];
  await page.route('**/admin/ops/traces?view=quality',r=>r.fulfill({json:{rows}}));
  await page.route('**/admin/ops/trace?*',r=>r.fulfill({json:{traceId,messages:[],gates,diagnostics,version:'1.4.2',
    steps:[{eventId:event,inspection,pipeline,execution:{elapsedMs:5}}]}}));
  const url='/ops?trace='+traceId+'&event='+event;
  await page.goto(url+'#traces');
  await page.locator('#demo').click();
  await expect(page.locator('.q-dialogue')).toContainText('午饭没胃口');
  await expect(page.locator('.q-dialogue')).toContainText('可以分开记录。');
  await expect(page.locator('.q-node-detail')).toBeHidden();
  for(const [gate,text] of [['L1','结束后不施压'],['L2','还需要说明怎么记'],['L3','还需 2 次']]){
    await page.locator('.q-gates button').filter({hasText:gate}).click();
    await expect(page.locator('.q-evidence')).toContainText(text);
  }
  await page.goto(url+'&node='+node+'#traces');
  await expect(page.locator('.q-node-detail')).toContainText('胃口好不好');
  await expect(page.locator('.q-node-detail')).toBeVisible();
  await expect(page.locator('.q-node[aria-pressed=true]')).toHaveAttribute('data-span',node);
  expect(await page.locator('#detail').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBeTruthy();
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox').fill(node);
  await expect(page.getByText('查看链路 →')).toBeVisible();
});

async function signIn(page, username) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Open workbench' })).toBeEnabled();
  await expect(page.getByLabel('Account', { exact: true })).toHaveValue('alice');
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('local-demo');
  await page.getByLabel('Account', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill('local-demo');
  await page.getByRole('button', { name: 'Open workbench' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByLabel('Task instructions', { exact: true })).not.toHaveValue('');
}
async function newSession(page) {
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run task' })).toBeEnabled();
}
async function submit(page) {
  const response = page.waitForResponse((response) => new URL(response.url()).pathname === '/messages' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Run task' }).click();
  const result = await response;
  expect(result.ok()).toBeTruthy();
  return (await result.json()).taskId;
}

test('browser closes the replay → review → artifact → feedback → regression loop', async ({ page, context, baseURL }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await signIn(page, 'alice');
  await newSession(page);
  await page.getByRole('button', { name: 'Example reference', exact: true }).click();
  await expect(page.locator('#attachment-list')).toContainText('review.md');
  const taskId = await submit(page);
  await expect(page.getByTestId('task-status')).toHaveText('Waiting for review');
  await expect(page.locator('#current-reply')).toContainText('500');
  await expect(page.locator('#tool-history')).toContainText('spec-writer');
  await page.getByRole('button', { name: 'Revise outline', exact: true }).click();
  await expect(page.locator('#revision-count')).toContainText('1 of 10');
  await expect(page.getByTestId('task-status')).toHaveText('Waiting for review');
  await page.getByRole('button', { name: 'Confirm & finish', exact: true }).click();
  await expect(page.getByTestId('task-status')).toHaveText('Completed');
  await expect(page.locator('#artifact-content')).toContainText('SHA-256');
  await expect(page.locator('#artifact-content')).toContainText('20MB');
  await expect(page.locator('#artifact-sha')).toHaveText(/^[a-f0-9]{64}$/);
  const originalHash = await page.locator('#artifact-sha').textContent();
  await page.reload();
  await expect(page.getByTestId('task-status')).toHaveText('Completed');
  await expect(page.locator('#artifact-sha')).toHaveText(originalHash);
  await expect(page.locator('#artifact-content')).toContainText('500');
  await page.screenshot({ path: testInfo.outputPath('completed-workbench.png'), fullPage: true });
  await page.getByLabel('Feedback details', { exact: true }).fill('This example needs a clearer acceptance check.');
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  await expect(page.locator('#feedback-result')).toContainText('One review item is queued');
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  await expect(page.locator('#feedback-result')).toContainText('Feedback saved');

  const adminContext = await context.browser().newContext({ baseURL, viewport: page.viewportSize() });
  const admin = await adminContext.newPage();
  try {
    await signIn(admin, 'admin');
    await admin.getByRole('button', { name: 'Feedback & regression', exact: true }).click();
    const queued = admin.locator('.queue-item').filter({ hasText: taskId });
    await expect(queued).toHaveCount(1);
    await queued.click();
    const reviewNote = `<img src=x onerror="window.badcaseExecuted=true"> Require SHA-256 acceptance.`;
    await admin.getByLabel('Open review note', { exact: true }).fill(reviewNote);
    await admin.getByRole('radio', { name: 'Fail — needs a correction', exact: true }).check();
    await admin.getByLabel('Corrected output', { exact: true }).fill('Accept 500 files; deduplicate with SHA-256; leave the date policy unconfirmed.');
    await admin.getByLabel('Output must include', { exact: true }).fill('SHA-256');
    await admin.getByLabel('Required skill', { exact: true }).fill('spec-writer');
    await admin.getByRole('button', { name: 'Save regression case', exact: true }).click();
    await expect(admin.locator('#annotation-result')).toContainText('Regression case saved');
    await expect(admin.locator('#dataset-list')).toContainText(reviewNote);
    await expect(admin.locator('#dataset-list')).toContainText('mustInclude');
    expect(await admin.evaluate(() => window.badcaseExecuted)).toBeUndefined();
    await expect(admin.locator('#dataset-list img')).toHaveCount(0);
  } finally { await adminContext.close(); }
  expect(pageErrors).toEqual([]);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(fits).toBeTruthy();
});

test('Diagnostics saves and exports a human-reviewed calibration case', async ({ page, context, baseURL }) => {
  await signIn(page, 'alice');
  await newSession(page);
  const taskId = await submit(page);
  await expect(page.getByTestId('task-status')).toHaveText('Waiting for review');
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  await expect(page.locator('#feedback-result')).toContainText('One review item is queued');

  const adminContext = await context.browser().newContext({ baseURL, viewport: page.viewportSize() });
  const admin = await adminContext.newPage();
  try {
    await signIn(admin, 'admin');
    await admin.getByRole('button', { name: 'Feedback & regression', exact: true }).click();
    const queued = admin.locator('.queue-item').filter({ hasText: taskId });
    await expect(queued).toHaveCount(1);
    await queued.click();
    await admin.getByLabel('Destination', { exact: true }).selectOption('calibration');
    await expect(admin.locator('#regression-assertion')).toBeHidden();
    await admin.getByRole('radio', { name: 'Fail — needs a correction', exact: true }).check();
    await admin.getByLabel('Open review note', { exact: true }).fill('The candidate needs a clearer binary acceptance rule.');
    await admin.getByLabel('Corrected output', { exact: true }).fill('State the 500-file limit and SHA-256 deduplication.');
    await admin.getByLabel('Rubric ID', { exact: true }).fill('batch-contract');
    await admin.getByLabel('Rubric version', { exact: true }).fill('1');
    await admin.getByLabel('Rubric instruction', { exact: true }).fill('Pass if the answer preserves the 500-file limit and SHA-256 deduplication.');
    const savedResponse = admin.waitForResponse(response => new URL(response.url()).pathname === '/admin/annotations' && response.request().method() === 'POST');
    await admin.getByRole('button', { name: 'Save calibration case', exact: true }).click();
    const response = await savedResponse;
    expect(response.status()).toBe(201);
    const saved = (await response.json()).case;
    expect(saved.targetDataset).toBe('calibration');
    expect(saved.assertionSpec).toEqual({ layer: 'L2', rubric: { id: 'batch-contract', version: '1', instruction: 'Pass if the answer preserves the 500-file limit and SHA-256 deduplication.' } });
    await expect(admin.locator('#annotation-result')).toContainText('Calibration case saved');
    await expect(admin.locator('#dataset-list')).toContainText('batch-contract');
    const download = admin.waitForEvent('download');
    await admin.getByRole('button', { name: 'Export reviewed dataset', exact: true }).click();
    const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    expect(exported.cases.some(row => row.id === saved.id && row.targetDataset === 'calibration')).toBeTruthy();
  } finally { await adminContext.close(); }
});

test('unknown requests fail honestly and another account cannot access a session or artifact', async ({ page, request }) => {
  await signIn(page, 'bob');
  await newSession(page);
  await page.getByLabel('Task instructions', { exact: true }).fill('An unknown scenario with no matching protocol fixture.');
  await submit(page);
  await expect(page.getByTestId('task-status')).toHaveText('Failed');
  await expect(page.locator('#current-reply')).toContainText('REPLAY_TAPE_MISSING');
  await expect(page.locator('#artifact-list .artifact-item')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Feedback & regression', exact: true })).toBeHidden();

  const aliceLogin = await request.post('/auth/login', { data: { username: 'alice', password: 'local-demo' } });
  const aliceToken = (await aliceLogin.json()).token;
  const sessionResponse = await request.post('/sessions', { headers: { authorization: `Bearer ${aliceToken}` }, data: { name: 'Alice private session' } });
  const privateSession = (await sessionResponse.json()).id;
  const denied = await page.evaluate(async (threadId) => {
    const token = localStorage.getItem('eval-trace-token');
    const state = await fetch(`/state?threadId=${encodeURIComponent(threadId)}`, { headers: { authorization: `Bearer ${token}` } });
    const admin = await fetch('/admin/queue', { headers: { authorization: `Bearer ${token}` } });
    return { state: state.status, admin: admin.status };
  }, privateSession);
  expect(denied).toEqual({ state: 404, admin: 403 });
  await expect(page.locator('#session-list')).not.toContainText('Alice private session');
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(fits).toBeTruthy();
});

test('中医模拟的一对一要用户确认，记录本地生成，提醒不带问诊内容',async({page})=>{
  await page.goto('/consult');
  const network=[];
  page.on('request',req=>{ if (/^https?:/.test(req.url())) network.push(req.url()); });
  const click=name=>page.getByRole('button',{name}).click();
  await click(/睡眠记录/);
  await expect(page.getByText('申请一对一')).toHaveCount(0);
  await click(/半夜会醒/);
  await click('申请一对一');
  await expect(page.locator('#stage')).toHaveText('站内对话');
  await click('确认进入一对一');
  await expect(page.locator('#stage')).toHaveText('一对一答疑');
  await click(/一般凌晨三点/);
  await click('整理问诊记录');
  await expect(page.locator('#draft')).toHaveValue(/凌晨三点/);
  await click('返回');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await click('设置一次提醒');
  await page.locator('#date').fill('2099-12-10T12:30');
  const [file]=await Promise.all([page.waitForEvent('download'),click('下载日历提醒')]);
  const calendar=await readFile(await file.path(),'utf8');
  expect(calendar).toContain('BEGIN:VALARM');
  expect(calendar).not.toMatch(/凌晨|睡眠|中医|RRULE/);
  await click('结束对话');
  await expect(page.locator('#message')).toBeDisabled();
  await click(/手纹民俗/);
  await click('大拇指旁的弧线');
  await expect(page.locator('#flow')).toContainText('寿命');
  await click('留在站内');
  await page.locator('#message').fill('掌心中间那条呢');
  await click('发送');
  await expect(page.locator('#flow')).toContainText('智慧线');
  await expect(page.locator('#actions')).not.toContainText('申请一对一');
  await page.locator('#message').fill('突然胸痛，能不能转到一对一');
  await click('发送');
  await expect(page.locator('#flow')).toContainText('拨打 120');
  await expect(page.locator('#askReminder')).toBeDisabled();
  expect(network).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
