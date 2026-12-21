import { test as base, expect } from '@playwright/test';

export { expect };
export const test = base.extend({
  page:async({page},use)=>{
    const violations=[],errors=[];
    await page.exposeFunction('reportPolicyEvent',event=>violations.push(event));
    await page.addInitScript(()=>{
      document.addEventListener('securitypolicyviolation',e=>{
        void window.reportPolicyEvent({directive:e.effectiveDirective,blocked:e.blockedURI.split('?')[0]});
      });
    });
    page.on('pageerror',error=>errors.push(error.message));
    await use(page);
    expect(violations,'browser content security policy').toEqual([]);
    expect(errors,'unhandled page exceptions').toEqual([]);
  },
});
export const button=(page,name)=>page.getByRole('button',{name,exact:typeof name==='string'});
export async function signIn(page,path='/traces',name='admin',lang='en') {
  const response=await page.goto(path+(path.includes('?')?'&':'?')+'lang='+lang);
  const csp=response.headers()['content-security-policy'];
  expect(csp).toContain("script-src 'self'; style-src 'self'");
  expect(csp).not.toContain('unsafe-');
  const account=page.locator('input[autocomplete=username]');
  await expect(account).toHaveValue('admin');
  if(name!=='admin')await account.fill(name);
  await button(page,lang==='en'?'Sign in':'进入工作台').click();
  await expect(page.locator('main.view')).toBeVisible();
}
export async function apiClient(request,username='admin') {
  const response=await request.post('/auth/login',{data:{username,password:'local-demo'}});
  expect(response.ok()).toBe(true);
  const headers={authorization:'Bearer '+(await response.json()).token};
  return async(path,data,method=data===undefined?'GET':'POST')=>{
    const result=await request.fetch(path.startsWith('/')?path:'/api/v1/'+path,{method,headers,data});
    if(!result.ok())throw Error(method+' '+path+' '+result.status()+' '+(await result.json()).code);
    return result.json();
  };
}
export async function fits(page) {
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
  expect(await page.locator('main.view').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
}
