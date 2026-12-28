import {test,expect,button,signIn,fits} from './v1-browser.mjs';
import {useJudge} from './local-judge-support.mjs';

test('a trace can request local scoring and inspect the bound ballot after reload',async({page})=>{
  await useJudge(async({baseUrl,save,mock})=>{
    const {doc}=await save();
    await signIn(page,baseUrl+'/traces?trace='+doc.traceId);
    await button(page,/L2 Model judge/).click();
    await button(page,'Judge this reply locally').click();
    const card=page.getByTestId('local-ballot');
    await expect(card).toContainText('Too many lines');
    await expect(card).toContainText('First line.');
    await expect(card).toContainText('1 / 3');
    await card.locator('summary').click();
    await expect(card).toContainText(mock.revision);
    await fits(page);
    await page.reload();await button(page,/L2 Model judge/).click();
    await expect(card).toContainText('Contains the line');
    await expect(button(page,'Judge this reply locally')).toHaveCount(0);
    expect(mock.calls).toHaveLength(1);
  });
});
