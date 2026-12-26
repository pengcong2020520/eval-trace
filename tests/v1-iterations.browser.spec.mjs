import {test,expect,signIn,button,fits} from './v1-browser.mjs';
import {run} from './iteration-support.mjs';
import {scenario} from './iteration-fixture.mjs';

test('adopt a repair, bind a build, check its status, inspect a drill and reopen the issue',async({page})=>{
  await run(async(db,api,bob,alice,baseUrl)=>{
    const {id,policy,make,upload,step}=await scenario(db,api,bob);
    const issue=(await api('/badcases/'+id)).issueId;
    await signIn(page,baseUrl+'/review?tab=badcases&id='+id+'&issue='+issue);
    await expect(page.getByText('Distinct local results')).toBeVisible();
    const area=page.getByRole('region',{name:'Iteration and release'});
    const note=area.getByLabel('Decision reason',{exact:true});
    await expect(area.getByText('Awaiting decision',{exact:true})).toBeVisible();
    await expect(button(area,'Adopt candidate')).toBeDisabled();
    await note.fill('Keep the change for a test build');
    await button(area,'Adopt candidate').click();
    await expect(area.getByText('Adopted · build needed')).toBeVisible();
    await note.fill('Bind the verified build');
    await area.getByLabel('Target version',{exact:true}).fill(policy.canaryVersion);
    await area.getByLabel('Build SHA-256',{exact:true}).fill(policy.canaryHash);
    await fits(page);
    await button(area,'Track build').click();
    await expect(area.getByText('Awaiting build evidence')).toBeVisible();
    await upload(make(false,true));await upload(make(true,true));
    await button(area,'Refresh evidence').click();
    await expect(area.getByText('Verified · awaiting release receipt')).toBeVisible();
    await expect(area.getByText('2.0.0 · 100.0%',{exact:true})).toBeVisible();
    await area.getByText('Compare delivered requests').click();
    await fits(page);
    await step('shadow');
    await button(area,'Refresh evidence').click();
    await expect(area.getByText('Release drill',{exact:true})).toBeVisible();
    await step('rollback');await page.reload();
    await expect(area.getByText('Rolled back · reopened')).toBeVisible();
    await area.locator('summary').filter({hasText:'Decision log'}).click();
    await expect(area.getByText('Keep the change for a test build')).toBeVisible();
    await fits(page);
  });
});
