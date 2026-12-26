import {randomUUID} from 'node:crypto';
import {test,expect,apiClient,button,signIn,fits} from './v1-browser.mjs';
import {note} from './study-support.mjs';

test('inspect downstream variant and repeat one edit without changing the delivered trace',async({page,request})=>{
  const client=await apiClient(request);
  const doc=note('1.0.0',{example:randomUUID(),cohort:randomUUID()});
  await client('traces',doc);
  await signIn(page,'/review?tab=badcases&id='+doc.traceId);
  const panel=page.getByRole('region',{name:'Single-variable experiments'});
  await panel.locator('summary').filter({hasText:'Local improvement'}).click();
  await expect(panel.getByText('Variant · unsent')).toBeVisible();
  await expect(panel.getByText('River noon',{exact:true})).toBeVisible();
  await panel.getByText('Adjust one variable').click();
  await expect(panel.getByLabel('Experimental limit')).toHaveValue('2');
  await button(panel,'Test in isolation').click();
  await expect(panel.getByRole('status')).toContainText('Identical experiments');
  await expect(panel.getByText('Local improvement')).toHaveCount(1);
  expect((await client('badcases/'+doc.traceId)).output).toBe('noon');
  await fits(page);
});
