import {test,expect,signIn,button,fits} from './v1-browser.mjs';
import {make,run} from './iteration-support.mjs';
import {hash,json} from '../app/core/contracts.mjs';

test('archive review uses grounded votes and labels them for triage only',async({page})=>{
  await run(async(db,api,bob,alice,url)=>{
    const d=make('1.0.0','Only available locally');d.spans.pop();
    await api('/traces',d);
    const rubric='Visibility',task='Time',dialogue=[['user',d.spans[0].input],['ai',d.spans[0].output]];
    const data={rubric,task,maxScore:2,dimensions:[{name:'Provided time',minimum:2,blocking:true}],
      votes:['first','second'].map(model=>({model,receipt:model,input:hash(json([rubric,{task,dialogue}])),
        quote:'available locally',scores:[0]}))};
    await signIn(page,url+'/review?tab=badcases&id='+d.traceId);
    await page.locator('summary').filter({hasText:'Independent review and checks'}).click();
    await page.locator('input[name="panel"]').setInputFiles({name:'votes.json',mimeType:'application/json',buffer:Buffer.from(json(data))});
    await button(page,'Verify archived reviews').click();
    await expect(page.getByText('Archived reviews · triage only',{exact:true})).toBeVisible();
    await expect(page.getByText('Both missed',{exact:true})).toBeVisible();
    await fits(page);
  });
});
