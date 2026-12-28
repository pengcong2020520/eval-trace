import {request} from 'node:http';
import {readBoundedJson} from './revision-evidence.mjs';

// Keep credentials outside trial inputs, callbacks, traces and error payloads.
// There is no redirect, proxy, remote-host or shell execution path here.
export function localTrialApi({port,token,signal}) {
  if(!Number.isInteger(port)||port<1||port>65535||typeof token!=='string'||!/^[\x21-\x7e]+$/.test(token))
    throw Error('INVALID_TRIAL_CONNECTION');
  return async (path,input)=>{
    if(!/^\/(?:trial-plans|traces(?:\/[\w.:%@-]+(?:\/judge)?)?)$/.test(path))throw Error('INVALID_TRIAL_ENDPOINT');
    const data=input==null?null:Buffer.from(JSON.stringify(input));
    const timeout=AbortSignal.timeout(300000);
    const response=await new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,agent:false,method:data?'POST':'GET',path:'/api/v1'+path,
        signal:signal?AbortSignal.any([timeout,signal]):timeout,
        headers:{authorization:'Bearer '+token,...(data?{'content-type':'application/json','content-length':data.length}:{})}},resolve);
      req.on('error',reject);
      req.end(data);
    });
    const result=await readBoundedJson({body:response},16*1024*1024);
    if(response.statusCode!==200){
      const code=/^[A-Z0-9_]+$/.test(result?.code)?result.code:'TRIAL_API_FAILURE';
      throw Object.assign(Error(code),{status:response.statusCode,code});
    }
    return result;
  };
}
