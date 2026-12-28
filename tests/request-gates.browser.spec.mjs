import {randomUUID} from 'node:crypto';
import {startRequest} from '../app/observability/request-trace.mjs';
import {test,expect,button,signIn,apiClient,fits} from './v1-browser.mjs';

test('session scores never replace request votes in the three layer view',async({page,request})=>{
  const api=await apiClient(request),sessionId=randomUUID();
  const r=startRequest({sessionId,businessTaskId:'check',name:'check',input:'What is the first value?'});
  r.record('delivery',{output:{status:'sent',text:'One'}});
  const {requests}=await api('traces',r.finish({output:'One'}));
  const route='traces/'+r.traceId+'/evaluation';
  const grade={sessionId,requests,receiptId:randomUUID(),evaluator:'external',rubric:'v1',max:5,
    dimensions:[{id:'clarity',score:5,threshold:4}]};
  await api(route,{...grade,scope:'session'});
  await signIn(page,'/traces?trace='+r.traceId);
  const view=page.getByLabel('Evaluation layers');
  await expect(view).toContainText('1 / 3 measured');
  await expect(button(page,/L1 Rules/)).toContainText('Passed');
  await button(page,/L2 Model judge/).click();
  await expect(view).toContainText('No judge score bound');
  await page.getByTestId('session-grade').locator('summary').click();
  await expect(view).toContainText('Threshold 4');
  await button(page,/L3 Stability/).click();
  await expect(view).toContainText('No repeat plan');
  await fits(page);
  await api(route,{...grade,scope:'request',model:'judge',receiptId:randomUUID(),quote:'One'});
  await page.reload();
  await expect(view).toContainText('2 / 3 measured');
  await button(page,/L2 Model judge/).click();
  await expect(view).toContainText('external · judge · v1 · “One”');
  await fits(page);
  await page.goto('/review?tab=badcases&id='+r.traceId+'&lang=en');
  await expect(page.getByText('Request diagnostic · Passed',{exact:true})).toHaveCount(2);
  await expect(page.getByText('Request diagnostic · Insufficient',{exact:true})).toHaveCount(1);
  await fits(page);
});
