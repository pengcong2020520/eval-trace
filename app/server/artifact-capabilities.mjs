import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
const fail=(code,status=409)=>{throw Object.assign(new Error(code),{code,status});};
const hash=value=>createHash('sha256').update(value).digest('hex');
export function boundedEditDistance(before,after,{maxCharacters=2000,maxCells=1000000}={}) {
 if(before===after)return {value:0,method:'normalized-levenshtein'};
 const a=Array.from(before),b=Array.from(after);
 if(a.length>maxCharacters || b.length>maxCharacters || a.length*b.length>maxCells)return {value:null,method:'unavailable-size-limit'};
 let row=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){const next=[i];for(let j=1;j<=b.length;j++)next.push(Math.min(next[j-1]+1,row[j]+1,row[j-1]+Number(a[i-1]!==b[j-1])));row=next;}
 return {value:row[b.length]/Math.max(a.length,b.length,1),method:'normalized-levenshtein'};
}
export function createArtifactCapabilities({readFile,now=Date.now,ttlMs=60000,maxCapabilities=200}) {
 const previews=new Map();
 return {
  async issue(ownerId,path){if(!path.startsWith('outputs/') && !path.startsWith('drafts/'))fail('PREVIEW_OUTPUT_REQUIRED',400);
   const file=await readFile(ownerId,path);if(typeof file.content!=='string' || /\.html?$/i.test(path))fail('UNSAFE_PREVIEW_TYPE',415);
   for(const [key,item] of previews)if(item.expiresAt<=now())previews.delete(key);
   if(previews.size>=maxCapabilities)fail('PREVIEW_CAPACITY_LIMIT',429);
   const token=randomBytes(32).toString('base64url'),digest=hash(token),expiresAt=now()+ttlMs;
   previews.set(digest,{ownerId,path,sha256:file.sha256,expiresAt});return {url:`/preview/${token}`,sha256:file.sha256,expiresAt};},
  async read(token){if(typeof token!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(token))fail('PREVIEW_EXPIRED',410);
   const digest=hash(token),item=previews.get(digest);if(!item || item.expiresAt<=now()){previews.delete(digest);fail('PREVIEW_EXPIRED',410);}
   const file=await readFile(item.ownerId,item.path);
   if(!timingSafeEqual(Buffer.from(file.sha256),Buffer.from(item.sha256)))fail('PREVIEW_CHANGED',410);
   return {...file,path:item.path};},
  clear(){previews.clear();}
 };
}
