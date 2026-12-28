import {randomUUID} from 'node:crypto';
import {startRequest} from '../app/observability/request-trace.mjs';
import {test,expect,signIn,apiClient,fits} from './v1-browser.mjs';

test('quote and triage show the same supplied IDs and genuine gaps remain visible',async({page,request})=>{
  const api=await apiClient(request);
  for(const missing of [false,true]){
    const r=startRequest({sessionId:randomUUID(),businessTaskId:'test',name:'Note',input:'Which token?'});
    const lookup=r.record('lookup',{output:{ids:['p','q']}});
    const select=r.record('select',{output:{ids:['p','q']}});
    const context=r.record('context',{input:{lookup:lookup.spanId,selectionId:select.spanId},
      output:{evidence:['p',{id:'q'}],passages:[{id:'p',text:'token A'},{id:'q',text:'token B'}]}});
    const writer=r.record('generate',{input:{context:context.spanId,evidence:['p','q']},
      output:{text:'token A',citations:[missing?'outside':'p'],quote:'token A'}});
    const assembly=r.record('assemble',{input:{generationId:writer.spanId},output:{text:'token A'}});
    r.record('delivery',{from:{assemblyId:assembly},output:{status:'sent',text:'token A'}});
    await api('traces',r.finish({output:'token A'}));
    const target='/review?tab=badcases&id='+r.traceId;
    if(missing)await page.goto(target+'&lang=en');
    else await signIn(page,target);
    const detail=page.getByRole('button',{name:/Retrieval.*Selected 2.*Supplied 2.*Citations 1/});
    await expect(detail).toBeVisible();
    if(missing){
      await expect(detail).toContainText('Check outside');
      await expect(page.getByText(/Quote found in the supplied source/)).toHaveCount(0);
    }else{
      await expect(detail).not.toContainText('Check');
      await expect(page.getByText(/Quote found in the supplied source/)).toBeVisible();
    }
    await fits(page);
  }
});
