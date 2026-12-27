import {createHash} from 'node:crypto';

export const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const plain=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\d]/gu,'');
// The host adapts its own corpus and keeps the documents local. Exact phrases
// from the user outrank model-added associations. Anchors must occur inside
// the returned excerpt, not just somewhere else on a long page.
export function passageSearch(pages,locations,{locale='und'}={}){
 if(!Array.isArray(pages)||!pages.length||pages.some(p=>typeof p.body!=='string'||p.id==null)||
    new Set(pages.map(p=>String(p.id))).size!==pages.length)throw Error('INVALID_CORPUS');
 const refs=Map.groupBy(locations,x=>x.pid);
 const data=pages.map(({id,body})=>({id,body,search:plain(body),location:refs.get(id)?.[0]}));
 const revision=hash(data.map(p=>[p.id,hash(p.body),p.location]));
 const segment=new Intl.Segmenter(locale,{granularity:'word'});
 function find(query,history='',limit=4){
   if(!Number.isInteger(limit)||limit<1||limit>20||typeof query!=='string'||typeof history!=='string'||
     !query.trim()||query.length>600||history.length>10000)throw Error('INVALID_SEARCH');
   const terms=new Map();
   for(const [text,strength] of [[query,1],[history,.42]]){
     for(const m of text.matchAll(/[「“《‘"]([^”》」’"]{2,16})[”》」’"]/gu))terms.set(plain(m[1]),strength*2);
     for(const {segment:s,isWordLike} of segment.segment(text)){
       if(isWordLike&&s.length>=2)terms.set(plain(s),Math.max(strength,terms.get(plain(s))||0));
     }
     for(const seq of text.match(/[\p{L}]{2,}/gu)??[]){
       for(let len=Math.min(6,seq.length);len>=3;len--)for(let i=0;i+len<=seq.length;i++){
         const term=plain(seq.slice(i,i+len));
         terms.set(term,Math.max(strength*.8,terms.get(term)||0));
       }
       for(let i=0;i<seq.length-1;i++){
         const g=plain(seq.slice(i,i+2));
         if(!terms.has(g))terms.set(g,strength*.26);
       }
     }
   }
   const phrases=Array.from(history.matchAll(/[「“《‘"]([^”》」’"]{2,20})[”》」’"]/gu),m=>plain(m[1]));
   const exact=phrases.filter(t=>t.length>=3&&data.some(p=>p.search.includes(t)));
   const anchors=exact.length?exact:[...new Set(query.split(/\s+/u).map(plain).filter(t=>t.length>=3&&plain(history).includes(t)))].slice(0,12);
   const originals=anchors.slice(0,16).filter(t=>t.length>=3&&data.some(p=>p.search.includes(t)));
   for(const v of originals)terms.set(v,25);
   const index=new Map();
   for(const [term,w] of [...terms].sort((a,b)=>b[1]-a[1]).slice(0,94)){
     const hits=data.filter(p=>p.search.includes(term));
     const weight=w*Math.log((data.length+1)/(1+hits.length))*Math.min(term.length,6)*(term.length>=3?2.7:1);
     for(const page of hits){
       const entry=index.get(page.id)??{page,score:0,matches:[]};index.set(page.id,entry);
       const head=plain(page.location?.heading??'').includes(term);
       entry.score+=weight*(head?1.35:1);
       entry.matches.push({term,weight});
     }
   }
   const ranked=[...index.values()].map(r=>({...r,anchors:originals.filter(t=>r.page.search.includes(t)),score:r.score/Math.pow(1+r.page.search.length/580,.38)}))
     .sort((a,b)=>b.anchors.length-a.anchors.length||b.score-a.score||a.page.id-b.page.id);
   const list=[],seen=new Set();
   for(const {page:p,score,matches,anchors:covered} of ranked){

     if(!p.location||!matches.some(x=>x.weight>1.5))continue;
     const term=covered[0]??matches.sort((a,b)=>b.weight-a.weight)[0].term;
     let at=p.body.normalize('NFKC').toLowerCase().indexOf(term);
     if(at<0){
       const start=p.search.indexOf(term);
       let cursor=0;at=0;
       for(const c of p.body){
         if(cursor>=start)break;
         cursor+=plain(c).length;at+=c.length;
       }
     }
     const begin=Math.max(0,at-75),text=p.body.slice(begin,begin+260).trim();
     const visible=covered.filter(t=>plain(text).includes(t));
     if(originals.length&&!visible.length)continue;
     if(!text||seen.has(plain(text)))continue;
     seen.add(plain(text));
     const {path,start,end,heading}=p.location;
     list.push({anchors:visible,id:'P'+p.id,text,path,heading,start,end,offset:begin,term,score:+score.toFixed(2)});
     if(list.length>=limit*4)break;
   }
   return {revision,total:pages.length,matched:index.size,query,anchors:originals,list:list.sort((a,b)=>b.anchors.length-a.anchors.length||b.score-a.score).slice(0,limit)};
 }
 return {find,revision,total:data.length};
}
