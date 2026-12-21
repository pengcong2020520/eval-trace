import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect, button, signIn, apiClient, fits } from './v1-browser.mjs';

const attr=(key,value)=>({key,value:{stringValue:typeof value==='string'?value:JSON.stringify(value)}});
const id=()=>randomBytes(8).toString('hex');
test('the Chinese walkthrough connects a bad answer to the exact retrieval and generation spans',async({page,request})=>{
  const manual=await readFile('docs/playbook/01-four-layer-context-and-trace-diagnosis.md','utf8');
  // Extract only the example data and local paths. Never execute commands in documentation.
  const sample=JSON.parse(manual.split("<<'JSON'\n")[1].split('\nJSON\n')[0]);
  const links=[...manual.matchAll(/\(http:\/\/127\.0\.0\.1:4317(\/traces\?[^)]+)\)/g)].map(m=>m[1]);
  expect(links).toHaveLength(3);
  const api=await apiClient(request);
  expect((await api('traces',sample)).received).toBe(3);
  const record=await api('traces/'+sample.traceId);
  expect(record.ttftMs).toBe(370);
  expect(record.spans.find(s=>s.spanId==='answer').ttftMs).toBe(150);
  await signIn(page,links[0],'admin','zh');
  await expect(page.getByText('每批最多 100 个，分六批。',{exact:true}).last()).toBeVisible();
  await expect(page.getByRole('button',{name:/L1 规则检查/})).toContainText('未通过');
  for(const [path,evidence] of [[links[1],'导入旧版说明'],[links[2],'参考旧版说明，每批最多 100 个。']]){
    await page.goto(path);
    await expect(page.getByTestId('node-info')).toContainText(evidence);
    await fits(page);
  }
});

test('login uses demo defaults only on loopback demo and preserves password manager fields',async({page})=>{
  let logins=0;
  page.on('request',req=>{if(req.url().endsWith('/auth/login'))logins++;});
  await page.goto('/?lang=en');
  const name=page.locator('input[autocomplete=username]'),password=page.locator('input[autocomplete=current-password]');
  await expect(name).toHaveValue('admin');
  await expect(password).toHaveValue('local-demo');
  await button(page,/Developer/).click();
  await expect(name).toHaveValue('alice');
  expect(logins).toBe(0);
  await name.evaluate(field=>{field.value='admin';});
  await button(page,'简体中文').click();
  await expect(name).toHaveValue('admin');
  await button(page,'进入工作台').click();
  await expect(page).toHaveURL(/\/traces/);
  expect(logins).toBe(1);
  await fits(page);
  await page.route('**/health',r=>r.fulfill({json:{authMode:'preprovisioned'}}));
  await page.evaluate(()=>sessionStorage.clear());await page.reload();
  await expect(name).toHaveValue('');
  await expect(password).toHaveValue('');
  await expect(button(page,/管理员/)).toHaveCount(0);
});

test('scoped key → OTLP spans → input and response → waterfall → deep link → dataset and review',async({page,request,isMobile})=>{
  const traceId=randomBytes(16).toString('hex'),root=id(),search=id(),llm=id();
  const question='TraceFlow'+id(),collection='Cases '+id();
  await signIn(page);
  await button(page,'Connect app').click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Key name').fill(question);
  await button(dialog,'Create key').click();
  const secret=(await dialog.locator('code').filter({hasText:/^etk_[0-9a-f]{64}$/}).first().innerText()).trim();
  const headers={authorization:'Bearer '+secret};
  expect((await request.get('/api/v1/traces',{headers})).status()).toBe(403);
  const stamp=Date.now()-4000;
  const span=(spanId,name,from,to,attributes)=>({traceId,spanId,...(spanId!==root?{parentSpanId:root}:{}),
    name,attributes,startTimeUnixNano:(stamp+from)+'000000',endTimeUnixNano:(stamp+to)+'000000',status:{code:1}});
  const otlp=await request.post('/v1/traces',{headers,data:{resourceSpans:[{scopeSpans:[{spans:[
    span(search,'readKB',0,50,[attr('gen_ai.operation.name','retrieval'),attr('input.value','find this phrase'),
      attr('retrieval.documents',[{'document.id':'guide-7','document.content':'Cited section',cited:true}])]),
    span(llm,'model-call',50,950,[attr('gen_ai.operation.name','chat'),attr('gen_ai.ttft_ms','110')]),
    span(root,'answer',0,950,[attr('gen_ai.operation.name','invoke_agent'),attr('gen_ai.input.messages',[{role:'user',content:question}]),
      attr('gen_ai.output.messages',[{role:'assistant',content:'**Readable** response <script>noop()</script>'}])]),
  ]}]}]}});
  expect(otlp.ok()).toBeTruthy();
  await button(dialog,'Integration examples').click();
  for(const name of ['curl','Python','Node · TypeScript']){
    await button(dialog,name).click();
    await expect(dialog.locator('pre')).toContainText('EVAL_TRACE_KEY');
    expect((await dialog.locator('pre').innerText()).includes(secret)).toBe(false);
  }
  await button(dialog,'API keys').click();
  await dialog.locator('tbody tr').filter({hasText:question}).getByRole('button',{name:'Revoke'}).click();
  await button(dialog,'Revoke now').click();
  await expect(dialog.getByText('Revoked',{exact:true}).first()).toBeVisible();
  expect((await request.post('/v1/traces',{headers,data:{}})).status()).toBe(401);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(key=>JSON.stringify([localStorage,sessionStorage]).includes(key),secret)).toBe(false);
  await page.getByLabel('Search traces').fill(question);
  const row=page.locator('[data-trace="'+traceId+'"]');
  await expect(row).toBeVisible();
  await row.click();
  const thread=page.getByTestId('conversation');
  await expect(thread.locator('[data-role=user]')).toContainText(question);
  await expect(thread.locator('[data-role=assistant] strong')).toHaveText('Readable');
  await expect(thread.locator('script')).toHaveCount(0);
  await expect(page.getByText('Unscored',{exact:true})).toHaveCount(3);
  await button(page,'Queue review').click();await expect(page.getByText('Queued for review')).toBeVisible();
  await button(page,/^Spans/).click();
  const node=page.getByTestId('node-info');
  await page.getByTestId('waterfall').getByText('model-call').click();
  await expect(node).toContainText('110 ms');
  await expect(node).toContainText('790 ms');
  await page.getByTestId('waterfall').getByText('readKB').click();
  await expect(node).toContainText('Cited section');
  await expect(node).toContainText('guide-7');
  await expect(page).toHaveURL(new RegExp('span='+search));
  await page.reload();
  await expect(node).toContainText('Cited section');
  await fits(page);
  await button(page,'Add to dataset').click();
  await dialog.getByRole('combobox',{name:'Dataset',exact:true}).selectOption('new');
  await dialog.getByLabel('Dataset name').fill(collection);
  await button(dialog,'Save case').click();
  await expect(dialog).toHaveCount(0);
  await button(page,'Chat & quality').click();
  await expect(page.getByText(collection,{exact:true})).toBeVisible();
  const api=await apiClient(request);
  const ds=(await api('datasets')).items.find(d=>d.name===collection);
  const sample=(await api('datasets/'+ds.id+'/items')).items[0];
  expect([sample.sourceTraceId,sample.sourceSpanId]).toEqual([traceId,search]);
  if(!isMobile){
    const resize=page.getByRole('separator');
    await resize.press('ArrowLeft');await expect(resize).toHaveAttribute('aria-valuenow','56');
  }
  await button(page,'Close details').click();
  await expect(page.getByLabel('Search traces')).toHaveValue(question);
  await fits(page);
});

test('chat role, diagnostic gates, silent record, paired versions and large payload handling',async({page,request})=>{
  const api=await apiClient(request),sessionId=randomUUID(),prompt='Pair '+id();
  const ids=[];
  for(const [index,content] of ['first answer','next answer',null].entries()){
    const traceId=randomUUID();ids.push(traceId);
    await api('traces',{traceId,spans:[{spanId:id(),sessionId,agentVersion:'v'+index,kind:'agent',input:prompt,
      environment:'simulation',metadata:{gates:[{layer:'L1',status:'passed',checks:[{name:'shape',passed:true}]},
        {layer:'L2',status:'review',basis:'diagnostic_only'},{layer:'L3',status:'unknown',missing:2,trials:1}]},
      output:{messages:[{role:'user',content:prompt},...content?[{role:'assistant',content}]:[]]}}]});
  }
  await signIn(page,'/traces?trace='+ids[2]);
  await expect(page.getByText('No AI response recorded')).toBeVisible();
  await button(page,/L3 Stability/).click();
  await expect(page.getByText(/Additional trials needed/)).toBeVisible();
  await page.goto('/traces?trace='+ids[0]+'&tab=compare&compare='+ids[1]);
  await expect(page.getByTestId('conversation')).toHaveCount(2);
  await expect(page.getByTestId('conversation').nth(1)).toContainText('next answer');
  await button(page,'Queue blind pair').click();await expect(page.getByText('Queued for review')).toBeVisible();
  await fits(page);
  const traceId=id();
  await api('traces',{traceId,spans:[{spanId:id(),kind:'agent',input:'fold',output:'large '.repeat(1120)}]});
  await page.goto('/traces?trace='+traceId);
  const fold=button(page.getByTestId('conversation'),/Expand all/);
  await expect(fold).toHaveAttribute('aria-expanded','false');
  await fold.click();await expect(page.getByTestId('conversation').getByText('Collapse',{exact:true})).toBeVisible();
});
