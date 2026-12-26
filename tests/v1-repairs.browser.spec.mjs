import {randomUUID} from 'node:crypto';
import {test,expect,apiClient,signIn,fits,button} from './v1-browser.mjs';
import {note} from './study-support.mjs';
import {guard} from './repair-support.mjs';

test('a control regression blocks a patch and the review supports a reference without a keyword',async({page,request})=>{
  const client=await apiClient(request),cohort=randomUUID();
  const doc=note('1.0.0',{cohort,example:randomUUID()});
  await client('traces',guard(randomUUID(),{cohort,reject:true}));
  await client('traces',doc);
  await signIn(page,'/review?tab=badcases&id='+doc.traceId);
  const panel=page.getByRole('region',{name:'Candidate repair trials'});
  await expect(panel.getByText('Regression caught',{exact:true})).toBeVisible();
  await panel.getByText('Compare answers and inspect rows').click();
  await expect(panel.getByText('Proposed reply · unsent')).toBeVisible();
  await expect(panel.getByText('Pass → Fail',{exact:true})).toBeVisible();
  await fits(page);
  await button(panel,'Request blind comparison').click();
  await expect(panel.getByRole('status').filter({hasText:'Awaiting two independent reviews'})).toBeVisible();
  await fits(page);
  await button(page,'Review case').click();
  await expect(page.getByText('Regression caught',{exact:true})).toHaveCount(0);
  await button(page,'Fail').click();
  await page.getByLabel('Assertion',{exact:true}).selectOption('reference');
  await expect(page.getByLabel('Check phrase')).toHaveCount(0);
  await expect(page.getByText(/For semantic questions/)).toBeVisible();
  await fits(page);
});
