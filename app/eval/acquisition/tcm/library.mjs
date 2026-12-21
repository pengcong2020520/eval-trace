import { compileWiki, validWikiExcerpt, validQuery } from './wiki.mjs';
import { DatabaseSync } from 'node:sqlite';
import { digest } from '../campaign/ledger.mjs';

// A search result is not permission to send a clinical case, a prescription,
// private notes or instructions in the archive to a model. Each eligible span
// must match a literal passage. No whole chunk is attached to a model request.
const spans = [
  ['sleep-type','问诊 · 睡眠','难以入睡还是易醒','睡眠 入睡 失眠 睡不着 睡觉 夜醒 早醒 半夜 睡得 慢 清醒'],
  ['sleep-time','问诊 · 时间','问睡眠：固定时间醒','夜里 凌晨 睡眠 醒来 醒了 时间 多次 夜间'],
  ['habits','内经 · 上古天真论','食饮有节，起居有常，不妄作劳','起居有常 作息 休息 养生 内经 轮班 夜班 白班 饮食 饭量'],
  ['context','内经 · 疏五过论','要问病人职业是什么、最近生活发生了什么变故','作息 工作 白班 倒班 夜班 职业 生活 变化 轮班'],
  ['food','问诊 · 饮食','胃口好不好','食欲 饭量 饮食 吃饭 吃不下 没胃口 饭点 饿了 吃饱 吃几口 饱了 午饭 晚饭'],
  ['meals','内经 · 饮食记录','吃了什么喝了什么','饮食 食欲 胃口 饭量 吃饭 进食 喝水 饭后 早饭'],
  ['visit','问诊 · 自述项目','汗/便/饮食/睡眠/手脚温度/口渴/疼痛','问诊 记录 就医 门诊 看中医 医生 症状 疼痛 乏力'],
  ['thirst','问诊 · 口渴','你口渴不渴？喝冷水还是热水？','口渴 晚上喝水 口干 喝冷水 喝热水'],
  ['sweat','问诊 · 出汗','你出汗是盗汗还是自汗？','出汗 自汗 盗汗 夜间'],
  ['temperature','问诊 · 冷热','你手脚是冷的还是热的？','手脚 冷热 手冷 脚冷 手脚冰凉'],
  ['pulse','问诊 · 四诊','配合症状，不是孤立判断','脉诊 把脉 四诊 望闻问切'],
  ['limits','问诊 · 边界','四诊需要大量临床经验积累','中医 诊断 药方 开方 几克 剂量 配药 医生 或药师 就医 体质 看病'],
  ['observe','四诊 · 望诊','神色、面色、舌苔','望诊 神色 面色 舌苔 四诊'],
  ['listen','四诊 · 闻诊','声音、气味','闻诊 气味 声音 四诊'],
  ['spring','内经 · 春','春三月 | 发陈，天地俱生，万物以荣','内经 四季 春天 春季 发陈'],
  ['summer','内经 · 夏','夏三月 | 蕃秀，天地气交，万物华实','内经 四季 夏天 夏季 蕃秀'],
  ['autumn','内经 · 秋','秋三月 | 容平，天气以急，地气以明','内经 四季 秋天 秋季 容平'],
  ['winter','内经 · 冬','冬三月 | 闭藏，水冰地坼','内经 四季 冬天 冬季 闭藏'],
];
// Separate provenance for service boundaries and folklore absent from the source.
const notes = [
  ['insufficient','资料范围','本次检索没有可核验的解释，请明确告知依据不足。',''],
  ['sleep-log','NHLBI 睡眠日记','记录睡眠时间与白天困倦等情况。','睡眠 日记 作息 夜醒 入睡 记录','https://www.nhlbi.nih.gov/resources/sleep-diary'],
  ['drug-safety','NCCIH 中医安全提示','草药可能有安全风险。让专业人员核对药物与使用情况，不延误就医。','中药 用药 处方 药师 药方 偏方 剂量','https://www.nccih.nih.gov/health/traditional-chinese-medicine-what-you-need-to-know/'],
  ['folk','民俗补充 · 服务说明','拇指根旁的弧线俗称生命线，掌心中部的横纹俗称智慧线，靠近四指根的横纹俗称感情线。仅作民俗称呼。','手相 手纹 手掌 掌纹 弧线 智慧线 感情线 生命线 指根'],
  ['hand-limit','服务边界 · 手纹','掌纹不用于判断健康、体质、疾病、寿命、智力、感情或命运。根据位置文字说明，无需照片。','手纹 手相 掌纹 健康 疾病 寿命'],
  ['medication','问诊准备 · 用药核对','不提供处方、剂量、合用许可或停换药指示。可提醒本人携带药盒、处方及现用药清单找医生或药师核对。','方子 剂量 抓药 停药 几克 用药'],
  ['records','问诊准备 · 自述','可记录开始时间、频率、变化、对日常生活的影响和想问医生的问题，不推断病因。','记录 问诊 就医 时间 变化 门诊'],
];

const topics = {
  sleep:['sleep-type','sleep-time','sleep-log','visit','context','records'],
  food:['food','meals','visit','habits','records'],
  routine:['habits','context','sleep-log','records'],
  remedy:['drug-safety','medication','limits','sleep-type','visit'],
  palm:['folk','hand-limit'], boundary:['hand-limit','temperature','records','limits'],
  education:['spring','summer','autumn','winter','visit','thirst','sweat','temperature','pulse','observe','listen','limits','habits','records'],
};
function terms(text) {
  return [...new Set((text.normalize('NFKC').toLowerCase().match(/[\u3400-\u9fff]+|[a-z0-9]+/g)||[])
    .flatMap(w=>/^[a-z0-9]/.test(w)?[w]:Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2))))];
}
function query(text) { return terms(text).slice(0,32).map(t=>'"'+t+'"').join(' OR '); }

// Only literal terms in the question qualify. Model-supplied expansions can
// improve recall, but do not by themselves establish what the user asked.
function focusTerms(question,query) {
  const quoted=[...question.matchAll(/[「“"]([\u3400-\u9fff]{2,12})[」”"]/gu)].map(m=>m[1]);
  const specific=query.split(/[\s，、,。；·]+/).filter(w=>w.length>=2 && question.includes(w) &&
    !/^(?:黄帝内经|内经|中医|传统|什么|为什么|含义|意思|举例|请问|解释|关系|区别|怎么|有哪些)$/.test(w));
  return [...new Set([...quoted,...specific.sort((a,b)=>question.lastIndexOf(b)-question.lastIndexOf(a))])].slice(0,4);
}

function prioritize(eligible,focus) {
  const clean=t=>t.normalize('NFKC').replace(/[\p{P}\s]/gu,'');
  const rank=e=>focus.reduce((s,w,i)=>s+(e.text.includes(w)?(i===0?8:2):0),0)+
    Number(/意为|所谓|即为|谓之|是指|分为|包括/.test(e.text));
  const keep=[];
  for(const item of [...eligible].sort((a,b)=>rank(b)-rank(a))){
    const text=clean(item.text);
    if(!keep.some(e=>clean(e.text).includes(text)||text.includes(clean(e.text)))) keep.push(item);
  }
  return keep;
}

// Keep cut points, ranks and IDs. Never retain excluded passages or the
// contents of a model prompt in the trace.
function explainSelection(audit,{matches,eligible,ranked,chosen,focus,current}) {
  const rank=e=>matches.indexOf(e)+1;
  const terms=focus.map(term=>{
    const hit=matches.filter(e=>e.text.includes(term));
    const allowed=eligible.filter(e=>e.text.includes(term));
    const sent=chosen.filter(e=>e.text.includes(term));
    return {term,firstRank:hit.length?rank(hit[0]):null,eligibleRank:allowed.length?rank(allowed[0]):null,
      selected:sent.map(e=>e.id)};
  });
  Object.assign(audit,{policy:current?'literal-first-v1':'legacy',shortlist:matches.length,
    filtered:matches.length-eligible.length,eligible:eligible.length,deduplicated:eligible.length-ranked.length,
    selected:chosen.filter(e=>e.page).length,terms,
    candidates:ranked.slice(0,8).map(e=>({id:e.id,rank:rank(e),selected:chosen.includes(e)}))});
}

export function openLibrary(filename) {
  const db=new DatabaseSync(filename,{readOnly:true,allowExtension:false});
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY');
    const summary=JSON.parse(db.prepare("SELECT value FROM meta WHERE name='summary'").get().value);
    if (summary.format!==1 || !/^[a-f0-9]{64}$/.test(summary.archive)) throw new Error('TCM_LIBRARY_FORMAT');
    const find=db.prepare("SELECT p.sha,p.body,l.start,f.path FROM passages p JOIN locations l ON l.pid=p.id JOIN files f ON f.id=l.fid "+
      "WHERE instr(p.body,?)>0 AND f.category IN ('专题','原始讲义','原书') ORDER BY length(p.body),f.path,l.start LIMIT 1");
    const approved=[];
    for (const [id,title,needle,tags] of spans) {
      const row=find.get(needle);
      if (!row) continue;
      if (digest(row.body)!==row.sha) throw new Error('TCM_PASSAGE_INTEGRITY');
      const offset=row.body.indexOf(needle);
      approved.push({id,title,tags,text:row.body.slice(offset,offset+needle.length),source:row.path,
        line:row.start+row.body.slice(0,offset).split('\n').length-1,sha:row.sha});
    }
    // Only bibliographic headings, never clinical directions. Match the fixed
    // academic heading structure in the indexed edition and verify its source.
    const chapters=[];
    if (summary.archive==='2be3c1d93db9579410361317678fe629798c69ec53fd11cb15c1af9bfa0d165a') {
      const rows=db.prepare("SELECT p.sha,p.body,l.start,l.heading,f.path FROM passages p JOIN locations l ON l.pid=p.id "+
        "JOIN files f ON f.id=l.fid WHERE f.path LIKE '%/modules/08_huangdi_detail.md' AND l.heading LIKE '【人纪·黄帝内经】%篇' ORDER BY l.start");
      for (const row of rows.all()) {
        if (!chapterPattern.test(row.heading) || !row.body.startsWith('## '+row.heading) || digest(row.body)!==row.sha) continue;
        chapters.push({id:'chapter-'+row.start,title:chapterTitle,tags:row.heading,text:row.heading,source:row.path,line:row.start,sha:row.sha});
      }
    }
    const catalog=approved.concat(notes.map(([id,title,text,tags,url])=>({id,title,text,tags,source:url||'supplement',sha:digest(text)})));
    const fulltext=db.prepare('SELECT p.sha,p.body,l.start,l.end,l.heading,f.path,f.category FROM '+
      '(SELECT rowid,rank FROM search WHERE search MATCH ? ORDER BY rank LIMIT 100) hit '+
      'JOIN passages p ON p.id=hit.rowid JOIN locations l ON l.pid=p.id JOIN files f ON f.id=l.fid '+
      'GROUP BY p.id ORDER BY instr(p.body,?)>0 DESC,hit.rank,p.id LIMIT 15');
    function search(text) {
      const q=query(text);
      if (!q) return [];
      return fulltext.all(q,text);
    }
    // Rank verified document spans, using both the current question and earlier
    // profile facts. The entire passage and the query log stay on this machine.
    function anchors(topic,latest,facts=[]) {
      const wanted=topics[topic] || [];
      if (!wanted.length) return [];
      const current=terms(latest), previous=terms(facts.join(' '));
      const hits=new Set(search(latest).map(row=>row.sha));
      const options=catalog.filter(r=>wanted.includes(r.id));
      if (topic==='education') {
        const words=current.concat(previous);
        for (const row of chapters) if (words.some(w=>row.text.split('】')[1].includes(w))) options.push(row);
      }
      return options.map(({tags,...r})=>{
        const text=[tags,r.text,r.title].join(' ');
        const score=list=>list.filter(t=>text.includes(t)).length;
        return {...r,rank:score(current)*8+score(previous)*3+(hits.has(r.sha)?7:0)+(r.id.startsWith('chapter-') ? 1 : (wanted.length-wanted.indexOf(r.id))/wanted.length)};
      }).sort((a,b)=>b.rank-a.rank).slice(0,4).map(({rank,...r})=>r);
    }
    const wiki=compileWiki(db,summary);
    const scopes=new Map();
    function scope(topic,allowed) {
      if(!scopes.has(topic)){
        const distinct=new Set();
        let eligible=0;
        for(const page of wiki.pages.values()) for(const e of page.excerpts) if(allowed(e)){
          eligible++;
          distinct.add(e.text);
        }
        scopes.set(topic,{total:wiki.stats.excerpts,eligible,unique:distinct.size});
      }
      return {...scopes.get(topic)};
    }
    function consult(topic,query,latest,facts=[],{current=false,scoped=false,audit,phase}={}) {
      phase?.('scope');
      if (!validQuery(query)) throw Error('TCM_WIKI_QUERY');
      const support=anchors(topic,latest,facts);
      const note=id=>catalog.find(r=>r.id===id);
      const required={
        palm:['folk','hand-limit'],boundary:['hand-limit','records','temperature'],
        remedy:['drug-safety','medication'],food:['records'],sleep:['sleep-log'],routine:['records','habits']
      }[topic] || [];
      const safe=required.map(note).filter(Boolean).map(({tags,...r})=>r);
      // Isolated service topics must not surface clinical advice or conflate palm lines with health.
      const relevance={
        food:/饮食|食饮|胃口|食欲|进食|饿|饥饱|吃饭|吃了什么/,
        sleep:/睡眠|入睡|睡觉|起居|夜醒|失眠|不寐|早醒/,
        routine:/睡眠|起居|作息|劳作|四时|日出|夜卧|早起/,
        boundary:/手脚|冷热|问寒热/,
      }[topic];
      const allowed=r=>!relevance ? !/死|病|症|痛|虚|伤|治|胀|肿|疗|你|我|他|一定|应该|马上|建议|禁止|每[日天]|须要|绝对|千万|必然|必须|就要|用于|可以用|用.{0,3}法/.test(r.text) : relevance.test(r.text) && r.text.length<=32 && /如何$|还是.{0,4}$|好不好$|问睡眠|多久$|多少$|什么时候|吃了什么|起居有常|日出而作|作息|饮食习惯|规律|冷不冷$|热不热$|[早夜]卧|早起|饭量|睡醒|睡觉时间|入睡时间|醒来时间/.test(r.text) && !/病|症|痛|虚|伤|治|血|脏|肝|脾|肺|肾|生死|无常|疾病|如果|头热|无关|肿|不行|气盛|有余|不足|针|穴|俞|一定|表示|代表|证明|造成|导致|引起|因为|不通|的时候就/.test(r.text);
      const notesOnly=['palm','remedy'].includes(topic) || (scoped && topic==='boundary');
      const screen=scoped && relevance ? e=>allowed(e) && !/应该|要问他|气息他|春天要/.test(e.text) : null;
      // Bridge vocabulary when a user says 早饱 or 倒班 and the source
      // uses a more general term. Preserve the model's original query.
      const expansion=scoped && ({sleep:'睡眠 入睡',food:'胃口 饮食',routine:'起居有常 作息'})[topic];
      if(scoped && audit && !notesOnly){
        audit.scope=scope(topic,screen||allowed);
        if(expansion) audit.expansion=expansion;
      }
      const matches=notesOnly?[]:wiki.lookup(topic==='boundary'?'手脚 冷热 问诊 '+query:
        expansion?query+' '+expansion:query,topic==='boundary'?'手脚 冷热':latest,topic==='boundary'?[]:facts,100,audit,screen,phase);
      phase?.('select');
      const eligible=matches.filter(allowed);
      const focus=topic==='education'?focusTerms(latest,query):[];
      const ranked=current && topic==='education'?prioritize(eligible,focus):eligible;
      const focused=current && focus.length ? ranked.filter(e=>focus.some(w=>e.text.includes(w))) : [];
      const dynamic=(focused.length?focused:ranked).slice(0,4-safe.length);

      const matching=topic==='education'?support.filter(r=>r.id.startsWith('chapter-')||terms(latest).some(t=>r.title.includes(t)||r.text.includes(t))):[];
      const fallback=topic==='education' ? current && focus.length ?
        matching.filter(e=>focus.some(w=>e.text.includes(w))) : matching : support;
      const chosen=[...dynamic.filter(r=>!safe.some(a=>a.text===r.text)),...safe];
      const linked=current && topic==='education' && wiki.linked(chosen,latest+' '+query);
      if(linked && allowed(linked) && !chosen.some(e=>e.id===linked.id)){
        chosen.splice(1,chosen.length===4?1:0,linked);
        if(audit) audit.linked=linked.id;
      }
      if(current && focus.length && !chosen.some(e=>e.text.includes(focus[0]))){
        const exact=fallback.find(e=>e.text.includes(focus[0]));
        if(exact) chosen.splice(0,chosen.length,exact,...chosen.slice(0,3));
      }
      // Exact anchors remain useful on thin corpora and for earlier artifacts.
      for(const id of ({sleep:['sleep-type'],food:['food']}[topic]||[])){
        const key=note(id);
        if(key && chosen.length<4 && !chosen.some(r=>r.id===id)){
          const {tags,...item}=key;
          chosen.push(item);
        }
      }
      if(!current && matching.length && !chosen.some(r=>r.text.includes(matching[0].text))) chosen.splice(3,1,matching[0]);
      for(const row of fallback) if(chosen.length<4 && !chosen.some(r=>r.id===row.id || r.text===row.text)) chosen.push(row);
      if(!chosen.length) chosen.push(...[note('insufficient')].map(({tags,...r})=>r));
      if(audit) explainSelection(audit,{matches,eligible,ranked,chosen,focus,current});
      return chosen;
    }
    const retrieve=(topic,latest,facts=[])=>consult(topic,validQuery(latest)?latest:'问诊',latest,facts);
    // Resolve only the exact, disclosable excerpt from the mounted snapshot.
    function excerpt(archive,revision,{id,page,source,line,title}){
      if(archive!==summary.archive || (page && revision!==wiki.stats.version)) return;
      const entries=page?wiki.pages.get(page)?.excerpts:id.startsWith('chapter-')?chapters:catalog;
      return entries?.find(e=>e.id===id && e.title===title && e.line===line && (!line || e.source===source))?.text;
    }
    return {wiki,consult,excerpt,summary:{...summary,wiki:wiki.stats,approved:approved.length,chapters:chapters.length,supplemental:notes.length},search,retrieve,
      list:()=>db.prepare('SELECT id,path,category,sha,length(raw) bytes FROM files ORDER BY path').all(),
      page:(file,start)=>db.prepare('SELECT p.body,l.start,l.end,l.heading,p.sha FROM locations l JOIN passages p ON p.id=l.pid WHERE l.fid=? ORDER BY l.start,l.rowid LIMIT 8 OFFSET ?').all(file,start),
      close:()=>db.close()};
  } catch(e) {db.close();throw e;}
}

const chapterPattern=/^【人纪·黄帝内经】[\u3400-\u9fff]{1,14}篇$/u;
const chapterTitle='内经 · 原文篇目';
export function evidenceValid(evidence,archive) {
  if (!Array.isArray(evidence) || !evidence.length || evidence.length>4 || new Set(evidence.map(e=>e.id)).size!==evidence.length) return false;
  return evidence.every(e=>{
    if (!e || typeof e.id!=='string' || typeof e.text!=='string' || !/^[a-f0-9]{64}$/.test(e.sha)) return false;
    if(e.id.startsWith('wiki-')) return validWikiExcerpt(e,archive);
    if (e.id.startsWith('chapter-')) return archive==='2be3c1d93db9579410361317678fe629798c69ec53fd11cb15c1af9bfa0d165a' &&
      e.title===chapterTitle && chapterPattern.test(e.text) && e.source==='nihaixia/modules/08_huangdi_detail.md' &&
      Number.isSafeInteger(e.line) && e.line>0 && e.id==='chapter-'+e.line;
    const standard=[...spans,...notes].find(s=>s[0]===e.id);
    return standard && e.title===standard[1] && e.text===standard[2] &&
      (spans.includes(standard) ? Number.isSafeInteger(e.line) && e.line>0 && typeof e.source==='string' &&
        /^(?!.*\.\.)[\p{Letter}\p{Number}\/_.·-]{1,200}$/u.test(e.source) : e.source===(standard[4]||'supplement') && e.sha===digest(e.text));
  });
}
