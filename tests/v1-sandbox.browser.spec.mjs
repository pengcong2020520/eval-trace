import { test, expect, button, signIn, fits } from './v1-browser.mjs';
import { randomUUID } from 'node:crypto';

test('keyless sandbox retains user prompt, revision, signed bytes, feedback, adoption and trace after reload',async({page})=>{
  await signIn(page,'/sandbox','alice');
  const task=page.getByTestId('sandbox-task').first();
  await button(page,'Run sample').click();
  await expect(page.getByText('Live',{exact:true})).toBeVisible();
  await expect(task).toContainText('Awaiting confirmation');
  await expect(task.locator('[data-role=user]')).toContainText('请整理知识库批量导入方案');
  await expect(task.locator('[data-role=user]')).not.toContainText('大纲');
  await page.getByText(/Request changes/).click();
  await button(page,'Use sample revision').click();
  await button(page,'Submit revision').click();
  await expect(task).toContainText('20MB');
  await button(page,'Confirm and continue').click();
  await expect(task).toContainText('Completed');
  await page.reload();
  await expect(task).toContainText('Completed');
  await expect(task.locator('[data-role=user]')).toContainText('请整理知识库批量导入方案');
  await fits(page);
  await page.route('**/preview/*',route=>route.fulfill({contentType:'text/plain',body:'changed bytes'}),{times:1});
  await button(task,'Verify & preview').click();
  await expect(page.getByRole('alert')).toContainText('Hash verification failed');
  await expect(button(page,'Adopt artifact')).toHaveCount(0);
  await button(task,'Verify & preview').click();
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('SHA-256 verified');
  await expect(dialog).toContainText('20MB');
  await button(page,'Adopt artifact').click();
  await expect(dialog).toContainText('Adopted');
  await expect(dialog).toContainText('Edit distance 0');
  await page.keyboard.press('Escape');
  await task.getByLabel('Feedback',{exact:true}).fill('Clarify the acceptance conditions.');
  await button(task,'Improve').click();
  await expect(button(task,'Improve')).toHaveAttribute('aria-pressed','true');
  await task.getByRole('link',{name:/View trace/}).last().click();
  await expect(page.getByTestId('conversation')).toBeVisible();
  await expect(button(page,'Queue review')).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Rollout'})).toHaveCount(0);
  await fits(page);
});

test('stream resumes from the last event without duplicate or cross-session content',async({page})=>{
  const tid=randomUUID(),taskId=randomUUID();
  const session={id:tid,name:'SSE test',turns:[]};
  const job={threadId:tid,taskId,prompt:'Sample',stepId:'one',stepIndex:0,totalSteps:1,status:'running',updatedAt:10};
  const state={session,queue:{jobs:[job]}};
  let uid,after;
  await page.route('**/auth/login',async route=>{
    const response=await route.fetch();
    uid=(await response.json()).user.id;
    await route.fulfill({response});
  });
  const pack=(id,type,body)=>'id: '+id+'\nevent: '+type+'\ndata: '+JSON.stringify(body)+'\n\n';
  await page.route('**/state?*',r=>r.fulfill({json:state}));
  await page.route('**/events?*',r=>{
    const cursor=r.request().headers()['last-event-id'];
    const delta={ownerId:uid,threadId:tid,taskId,turnId:'one'};
    if(cursor)after??=cursor;
    const body=cursor?pack(10,'delta',{...delta,text:'SHOULD NOT APPEAR'})+
      pack(11,'delta',{...delta,text:' resumed'}):
      pack(7,'state',state)+pack(8,'delta',{...delta,text:'Progress'})+
      pack(9,'delta',{...delta,threadId:'other',text:'foreign'})+
      pack(10,'delta',{...delta,ownerId:'another',text:'private'});
    return r.fulfill({contentType:'text/event-stream',body});
  });
  await signIn(page,'/sandbox?thread='+tid);
  const task=page.getByTestId('sandbox-task');
  await expect(task).toContainText('Progress resumed');
  expect(after).toBe('10');
  await expect(task).not.toContainText(/foreign|private|SHOULD NOT APPEAR/);
});
