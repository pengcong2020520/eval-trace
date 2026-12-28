import {test,expect,button,fits,signIn} from './v1-browser.mjs';
import {runTrialPlan} from '../app/eval/trial-runner.mjs';
import {useJudge} from './local-judge-support.mjs';
import {approve,example,response} from './trial-support.mjs';

test('independent trials link to their own answers and remain diagnostic in the session totals',async({page})=>{
  await useJudge(async({api,mock,baseUrl})=>{
    const definition=example();
    definition.scenarios[0].inputs=['One question'];
    approve(mock);
    const run=await runTrialPlan({api,definition,openSession:()=>({turn:response})});
    await signIn(page,baseUrl+'/traces?trace='+run.results[0].traceId);
    await button(page,/L3 Stability/).click();
    const panel=page.getByTestId('local-trials');
    await expect(panel.locator('summary')).toHaveCount(3);
    await panel.locator('summary').nth(1).click();
    await expect(panel).toContainText(run.results[1].sessionId);
    await expect(panel).toContainText(String(run.results[1].seed));
    await fits(page);
    await panel.getByRole('link',{name:'View answer'}).first().click();
    await expect(page).toHaveURL(new RegExp(run.results[1].traceId));
    await expect(page.getByText(/Draft 2\./).first()).toBeVisible();
    await page.goto(baseUrl+'/traces?mode=diagnosis');
    await expect(page.getByText(/Editing|In-scope questions/).first()).toBeVisible();
    await expect(page.getByText(/L1 and L2 passed/).first()).toBeVisible();
    await expect(page.getByText('L3 Stable 1/1')).toBeVisible();
    await fits(page);
    expect(mock.calls).toHaveLength(3);
  });
});
