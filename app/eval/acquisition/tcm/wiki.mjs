import { digest } from '../campaign/ledger.mjs';

// Each page is an immutable view over one distinct fragment. Backlinks are
// private. An agent can read bounded excerpts, never the source or a file path.
const blockedPage=/忽略.{0,10}(?:要求|上文|规则|指令|提示)|(?:指令|提示词|系统消息|隐私|密码|秘钥|密钥|身份证|住址|手机号|微信|病历号|联系方式|患者|病人.{0,3}姓名|先生|女士|小姐|某某|个案|医案|病例|病案|病历|[男女][，, ]?\d+岁|岁[男女]|诊次|初诊|复诊|处方|用量|剂量|煎服|加减方|针刺)|\d{6}|@|https?:|[<>]|[a-z]{6}/i;
const blockedLine=/三流|我们|他说|他说的|某人|某年|我在|你们|诸位|联系方式|诊断为|消渴|肿大|加减|方药|推拿|胰脏|癌|煮|秘方|病症|几钱|吃.{0,6}碗|茯苓|白术|当归|黄芩|茱萸|茵陈|白芍|干姜|蜈蚣|乌头|半夏|石膏|麝香|犀角|桂皮|阿胶|柴胡|黄连|防风|柴胡|川芎|艾草|调理|揿针|取穴|募穴|针灸|用.{0,3}治|血虚|阴虚|阳虚|气虚|肾虚|补肾|药|黄芪|黄耆|人参|大黄|甘草|桂枝|麻黄|五味子|附子|麦冬|枣仁|半夏|直接|你要|你可以|要去|一定要|赶快|千万|口诀|建议|[→⇒*]|(?:\d|一|二|三|四|五|六|七|八|九|十|半|两)(?:枚|合|碗|粒|片|撮|勺|颗|盏|匙)|[／\\{}<>\[\]#\x00-\x1f]|开方|用药|服用|药物|方剂|中药|本草|药方|有效|主治|治病|治疗|疗效|功效|根治|治愈|确诊|判断为|就会|就是.{0,4}(?:病|虚|症|证|癌)|灸|下针|针法|穴位.{0,2}在|毒|病人|患者|剂|丸|散剂|汤|煎|[一二两三四五六七八九十半百千万\d]+[余多几]?(?:克|毫|斤|钱|两|岁|片|寸|升|分服|mg|g\b)|[我你他她]的?病例|保证|联系|关注|购买|请执行|必死|包治|禁忌|加群|手相|算命|寿命|运势|命理|癌|肿瘤|致死/i;
const books=/\/(?:03_yian|07_bimen|10_perspective)|天纪-|案例|医案|处方|病例|药方|病案|\/cases\//i;
const educational=['专题','原始讲义','原书'];
const usable=text=>typeof text==='string' && text.length>=6 && text.length<=98 && /[\u3400-\u9fff]{4}/.test(text.replace(/[，、：\s]/g,'')) &&
  !/(.{4,})\s*\1|[而以正的必会是气就乃，、：于能之故要]$|^[,，。；、]|(?:，\s*){2}/u.test(text) &&
  !blockedPage.test(text.normalize('NFKC').replace(/\s/g,'')) && !blockedLine.test(text.normalize('NFKC').replace(/ /g,''));
const clean=s=>s.normalize('NFKC').toLowerCase().replace(/[\u200b-\u200f\ufeff]/g,'');
const terms=s=>[...new Set((clean(s).match(/[\u3400-\u9fff]{2,}/g)||[]).flatMap(w=>
  Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2))))].filter(w=>!stop.has(w));
const stop=new Set('一个 什么 有人 怎么 可以 知道 请问 有没 没有 这个 那个 时候 就是 不是 每天 一下 大夫 医生 最近 中医 这是 哪些 这种 需要 情况 建议 记录 用户 问题 回答 能不 理解 意思 这个 你说 记一 告诉'.split(' '));
const sections=[
  ['睡眠与起居',/睡眠|入睡|早醒|夜醒|失眠|不寐|起居|睡觉/],['饮食与胃口',/饮食|食欲|胃口|食饮|进食|不欲食|饥饱/],
  ['寒热与汗',/怕冷|恶寒|寒热|冷暖|出汗|盗汗|自汗|手脚|汗出/],['望闻问切',/四诊|问诊|望诊|闻诊|脉诊|切诊|诊法|脉象|舌苔/],
  ['四时与养生',/春三月|夏三月|秋三月|冬三月|四季|四时|养生|四气调神/],['阴阳与五行',/阴阳|五行|五色|五味|五音/],
  ['经络与脏腑',/经脉|经络|脏腑|五脏|六腑|十二经|奇经/],['津液与气血',/口渴|津液|气血|营卫|里急/],
];
const keyOf=(page,source,line,text,revision)=>'wiki-'+digest([page,source,line,text,revision]).slice(0,20);
export function validWikiExcerpt(e,archive) {
  return typeof e.source==='string' && /^(?!.*\.\.)[\p{Letter}\p{Number}\/_.·-]{1,220}$/u.test(e.source) &&
    Number.isSafeInteger(e.line) && e.line>0 && usable(e.text) && e.page==='p-'+e.sha.slice(0,20) &&
    e.revision===revision(archive) && e.id===keyOf(e.page,e.source,e.line,e.text,e.revision) &&
    e.title==='Wiki · '+(sections.find(([,re])=>re.test(e.text))?.[0]||'原文摘录');
}
// Join OCR line wraps only within a paragraph, preserving the first
// contributing line. Bold headings and their definitions are one unit.
function* excerpts(body,raw){
  const blocks=raw ? body.split(/(?<=\n)(?=[ \t]*\n)/) : body.split('\n');
  let offset=0;
  for(const block of blocks){
    for(const match of block.matchAll(/[^。！？!?；;|→\n]+(?:\n(?=[^。\s！？!?；;|→])[^。！？!?；;|→\n]+)*/gu)){
      const line=match[0], end=match.index+line.length;
      const t=line.replace(/[\n*]/g,'').trim().replace(/^[\-"“•　 >\d.]+/,'').replace(/["” ]+$/,'');
      if(!t || (raw && (match.index===0 || end===block.length))) continue;
      const start=offset+block.slice(0,match.index).split('\n').length-1;
      yield {text:t,offset:start};
      if(/[?？]/.test(block[end]||'')){
        const part=t.split(/[,，：]/).at(-1).trim();
        if(part!==t) yield {text:part,offset:start+line.slice(0,line.lastIndexOf(part)).split('\n').length-1};
      }
    }
    offset+=raw ? block.split('\n').length-1 : 1;
  }
}
const revision=archive=>digest(['extractive-wiki-v3',archive]);
export const validQuery=q=>typeof q==='string' && q.length<=80 && !/[^\p{Letter}、 ，,。；·\d]/u.test(q) && terms(q).length>0;
export function compileWiki(db,summary) {
  const version=revision(summary.archive);
  const hits=db.prepare('SELECT p.sha FROM (SELECT rowid,rank FROM search WHERE search MATCH ? ORDER BY rank LIMIT 100) h JOIN passages p ON p.id=h.rowid ORDER BY h.rank,p.id');
  const pages=new Map(), topics=new Map(), index=new Map(), sentences=[];
  for(const row of db.prepare('SELECT p.sha,p.body,l.start,l.end,l.heading,f.path,f.category FROM passages p JOIN locations l ON p.id=l.pid JOIN files f ON f.id=l.fid ORDER BY p.id,f.path,l.start').iterate()){
    const id='p-'+row.sha.slice(0,20);
    if (!pages.has(id)) {
      if(digest(row.body)!==row.sha) throw Error('TCM_PASSAGE_INTEGRITY');
      pages.set(id,{id,sha:row.sha,topics:[],links:[],sources:[],body:row.body,excerpts:[]});
    }
    const {body,sha,...ref}=row;
    const page=pages.get(id);
    if(page.sha!==sha) throw Error('TCM_WIKI_COLLISION');
    page.sources.push(ref);
  }
  if(pages.size!==summary.passages) throw Error('TCM_WIKI_INCOMPLETE');
  for(const page of pages.values()){
    const source=page.sources.find(s=>educational.includes(s.category) && !books.test(s.path+' '+s.heading));
    const {body,sha}=page;
    page.topics=sections.filter(([,re])=>re.test(body)).map(([title])=>title);
    if(!page.topics.length) page.topics.push(page.sources[0].category);
    for(const title of page.topics){
      if(!topics.has(title)) topics.set(title,[]);
      topics.get(title).push(page.id);
    }
    if(!source || page.sources.some(s=>s.category==='医案') || blockedPage.test(clean(body).replace(/^>\s*/gm,'').replace(/\s/g,'').replace(/处方|用量|剂量|煎服|针刺/g,''))) continue;
    const restricted=blockedPage.test(clean(body).replace(/^>\s*/gm,'').replace(/\s/g,''));
    for(const {text,offset} of excerpts(body,source.path.endsWith('.txt'))){
        if(restricted && !/^(?:还有|平时|你的?|问)?(?:睡眠|入睡|饮食|食欲|胃口|口渴|出汗|手脚|饮水|睡觉).{0,10}(?:如何|好不好|多久|多少|怎么样|是不是|冷不冷|热不热|什么)$/.test(text)) continue;
        if(!usable(text) || !terms(text).length) continue;
        const id=keyOf(page.id,source.path,source.start+offset,text,version);
        const item={id,title:'Wiki · '+(sections.find(([,re])=>re.test(text))?.[0]||'原文摘录'),text,
          source:source.path,line:source.start+offset,sha,page:page.id,revision:version};
        if(!validWikiExcerpt(item,summary.archive)) continue;
        const idx=sentences.length;
        page.excerpts.push(item);
        sentences.push(item);
        for(const word of terms(text)){
          if(!index.has(word)) index.set(word,[]);
          index.get(word).push(idx);
        }
    }
  }
  for(const ids of topics.values()) ids.forEach((id,i)=>{
    const page=pages.get(id);
    for(const other of [ids[i-1],ids[i+1]]) if(other && !page.links.includes(other)) page.links.push(other);
  });
  const eligible=[...pages.values()].filter(p=>p.excerpts.length).length;
  const stats={version,pages:pages.size,eligible,localOnly:pages.size-eligible,excerpts:sentences.length,topics:topics.size};
  // Score only disclosable text. Neither arbitrary source scans nor unsanitised
  // cross-links are exposed through the model's read-only knowledge mount.
  function lookup(query,question,facts=[],limit=4,audit,screen,phase){
    phase?.('fulltext');
    const scores=new Map();
    const tokens=[...new Set(terms(query+' '+question+' '+facts.slice(-3).join(' ')))].slice(0,32);
    if(!tokens.length) return [];
    const fulltext=hits.all(tokens.map(w=>'"'+w+'"').join(' OR '));
    const direct=new Set(fulltext.map(row=>'p-'+row.sha.slice(0,20)));
    const related=new Set([...direct].flatMap(id=>pages.get(id)?.links||[]));
    phase?.('rank');
    const add=(s,w)=>{
      for(const token of terms(s).slice(0,42)){
        const hits=index.get(token);
        if(!hits) continue;
        const weight=w*Math.log(1+sentences.length/hits.length);
        for(const idx of hits) scores.set(idx,(scores.get(idx)||0)+weight);
      }
    };
    add(question,4); add(query,3); add(facts.slice(-4).join(' '),1.5);
    const phrases=query.split(/[\s，、,。；]+/).filter(s=>s.length>=2);
    const ranked=Array.from(scores,([idx,v])=>{
      const item=sentences[idx];
      const bonus=(direct.has(item.page)?9:related.has(item.page)?3:0)+phrases.reduce((n,w)=>n+(item.text.includes(w)?Math.min(w.length,6)*4:0),0);
      const structure= /[:：]|、.*、|如何|还是|好不好|第[一二三四五六七八九十]问/.test(item.text)?2:1;
      const clarity=structure*(item.source.includes('huangdi_detail') ? 1.55 : 1)*
        (/曰|谓|是指|分为|包括|指的是|意为|之谓|称为|的时候|为什么|在于/.test(item.text)?1.35:1);
      const penalty=/则|病|症|痛|虚|伤|不通|大论篇|第[一二三四五六七八九十]/.test(item.text)?0.55:1;
      return {item,score:(v+bonus)*clarity*penalty/(1+Math.abs(item.text.length-30)/90)};

    }).sort((a,b)=>b.score-a.score || a.item.id.localeCompare(b.item.id,'en'));
    if(audit) Object.assign(audit,{fulltext:direct.size,scored:scores.size});
    // A disallowed excerpt must not consume a page's only slot or crowd
    // out a lower-ranked, eligible question before the shortlist cutoff.
    phase?.('screen');
    const candidates=screen?ranked.filter(({item})=>screen(item)):ranked;
    if(screen && audit) audit.screened=candidates.length;
    const out=[];
    for(const {item} of candidates){
      if(out.some(e=>e.page===item.page||e.text.includes(item.text)||item.text.includes(e.text))) continue;
      out.push({...item});
      if(out.length>=limit) break;
    }
    return out;
  }
  // A list of names in one passage may be expanded as consecutive pairs
  // elsewhere. Build links only from eligible excerpts. Require the same
  // ordering and an explicit relationship in the question or its query.
  const series=[];
  for(const item of sentences){
    const pieces=item.text.split(/[，、, ]+/u);
    if(pieces.length<3 || !pieces.every(s=>/^[\u3400-\u9fff]{3}$/u.test(s) && s[1]===pieces[0][1]) ||
       !pieces.slice(1).every((s,i)=>s[0]===pieces[i][2])) continue;
    series.push({item,relation:pieces[0][1],list:pieces.map(s=>s[0]).join('')});
  }
  function linked(items,question) {
    const found=series.find(s=>question.includes(s.relation) &&
      items.some(e=>e.text.replace(/[，、,\s]/g,'').includes(s.list) && e.text.includes(s.relation)));
    return found?{...found.item}:null;
  }
  return {stats,lookup,linked,pages,topics};
}
