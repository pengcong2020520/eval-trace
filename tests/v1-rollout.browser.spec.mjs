import { test,expect,button,signIn,fits } from './v1-browser.mjs';
import { withApplication,login,request } from '../scripts/test-helpers.mjs';

async function localRelease(run) {
  await withApplication(async({baseUrl})=>{
    const {token}=await login(baseUrl,'admin');
    const api=(path,body,method=body?'POST':'GET')=>request(baseUrl,'/api/v1/rollout/'+path,{token,body,method});
    await run({baseUrl,api,token});
  });
}
async function configure(page) {
  await page.getByLabel('Stable version').fill('v1');
  await page.getByLabel('Candidate version').fill('v2');
  await page.getByLabel('Max P95 (ms)').fill('8000');
  await button(page,'Save configuration').click();
  await expect(button(page,'Start shadow drill')).toBeEnabled();
}
async function next(page,label) {
  await button(page,label).click();
  const dialog=page.getByRole('dialog');
  await expect(button(dialog,'Confirm step')).toBeDisabled();
  await dialog.getByLabel('Reason for change').fill('Rehearsal only');
  await button(dialog,'Confirm step').click();
  await expect(dialog).toHaveCount(0);
}
test('one release path covers six steps, rollback and explicit incident recovery in replay',async({page})=>{
  test.setTimeout(50000);
  await localRelease(async({baseUrl,api})=>{
    await signIn(page,baseUrl+'/rollout');
    const track=page.getByRole('list',{name:'Release progress'});
    await expect(track.getByRole('listitem')).toHaveCount(6);
    await expect(button(page,'Start shadow drill')).toBeDisabled();
    await configure(page);
    expect((await api('overview')).policy.thresholds.maxP95Ms).toBe(8000);
    await fits(page);
    for(const [index,name] of ['Shadow','5%','20%','50/50','Full'].entries()){
      await next(page,index===0?'Start shadow drill':'Rehearse '+name);
      await expect(track.locator('[aria-current=step]')).toContainText(name);
      await expect(button(page,'Save configuration')).toHaveCount(0);
      await expect(button(page,'Emergency rollback')).toBeEnabled();
      if(index===3)await expect(page.getByText('The experiment window is still open.',{exact:false}).first()).toBeVisible();
      await fits(page);
    }
    const before=await api('overview');
    expect(before.drill).toBe(true);
    expect(before.history[0].source).toBe('fixture-drill');
    expect(before.history[0].bypassedForDrill).toContain('L2_REQUIRED');
    await button(page,'Emergency rollback').click();
    await page.getByLabel('Reason for change').fill('Recovery exercise');
    await button(page,'Confirm rollback').click();
    await expect(track.locator('[aria-current=step]')).toContainText('Off');
    await expect(button(page,'Start shadow drill')).toBeDisabled();
    await button(page,'Claim incident').click();
    await page.getByLabel('Resolution').fill('Stable version restored in the drill.');
    await button(page,'Verify drill recovery').click();
    await expect(page.getByText('Drill verified')).toBeVisible();
    const after=await api('overview');
    expect(after.incidents[0].state).toBe('resolved');
    expect(after.incidents[0].recovery.live).toBe(false);
    expect(after.policy.blockedHashes).toContain(before.policy.canaryHash);
    expect(after.step.blockers).toContain('CANDIDATE_BLOCKED');
    await fits(page);
  });
});

test('a stale release page cannot advance a newly bound build',async({page})=>{
  await localRelease(async({baseUrl,api})=>{
    await signIn(page,baseUrl+'/rollout');
    await configure(page);
    await button(page,'Start shadow drill').click();
    await page.getByLabel('Reason for change').fill('Old session');
    const view=await api('overview');
    await api('config',{stableVersion:'v1',canaryVersion:'v3',revision:view.revision},'PATCH');
    await button(page,'Confirm step').click();
    await expect(page.getByRole('alert')).toContainText('changed');
    await expect(page.getByLabel('Candidate version')).toHaveValue('v3');
    expect((await api('overview')).step.current).toBe('off');
    expect((await api('overview')).history.some(row=>row.action==='advance')).toBe(false);
  });
});

test('user-cluster permutation simulation never authorizes or mutates a release',async({page})=>{
  await localRelease(async({baseUrl,api})=>{
    await signIn(page,baseUrl+'/rollout');
    await button(page,'Simulate').click();
    const modal=page.getByRole('dialog');
    await modal.getByLabel('Users per arm').fill('3');
    await button(modal,'Calculate simulation').click();
    await expect(modal).toContainText('Too few independent users');
    await modal.getByLabel('Users per arm').fill('40');
    await modal.getByLabel('Candidate adoption (%)').fill('85');
    await button(modal,'Calculate simulation').click();
    await expect(modal).toContainText('4,000 permutations');
    await expect(modal).toContainText('Wilson 95%');
    await expect(modal).toContainText('Synthetic data');
    await page.keyboard.press('Escape');
    await expect(page.getByText('4,000 permutations',{exact:false})).toHaveCount(0);
    const unchanged=await api('overview');
    expect(unchanged.revision).toBe(0);
    expect(unchanged.ab.evidence).toBeNull();
    await fits(page);
  });
});

test('an operational failure opens its waterfall and the original empty response stays reviewable',async({page})=>{
  await localRelease(async({baseUrl,api,token})=>{
    const post=(route,body,status)=>request(baseUrl,route,{token,body,method:'POST',status});
    const {id}=await post('/sessions',{name:'Failure'},201);
    await post('/messages',{threadId:id,clientMessageId:'probe-missing',text:'Question without replay tape'},202);
    await expect.poll(async()=> (await api('overview')).recent[0]?.status).toBe('error');
    const row=(await api('overview')).recent[0];
    const record=await api('trace?id='+row.traceId);
    expect(record.steps[0].spans.length).toBeGreaterThan(0);
    await signIn(page,baseUrl+'/rollout');
    await button(page,/REPLAY_TAPE_MISSING/).click();
    const drawer=page.getByRole('dialog');
    await expect(drawer.getByTestId('node-info')).toContainText('outline');
    await expect(drawer.getByRole('link',{name:'Open full trace'})).toHaveAttribute('href',new RegExp(row.traceId));
    await drawer.getByRole('link',{name:'Open full trace'}).click();
    await expect(page.getByTestId('node-info')).toContainText('outline');
    await button(page,'Queue review').click();
    await expect(page.getByText('Queued for review')).toBeVisible();
    await page.goto(baseUrl+'/review');
    await expect(page.getByText('No reply this turn')).toBeVisible();
    await expect(page.getByTestId('conversation')).toContainText('Question without replay tape');
    await expect(page.getByText('No-reply samples are excluded from calibration.')).toBeVisible();
    await fits(page);
  });
});
