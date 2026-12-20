const $=id=>document.getElementById(id);
const tokenKey='eval-trace-token';
let token=localStorage.getItem(tokenKey),session,pending=false,ready=false,revision=0;
const errors={
  INVALID_CREDENTIALS:'请核对本机管理员账号和密码。', ADMIN_REQUIRED:'查阅原文需要管理员登录。',
  TCM_PROFILE_STALE:'这份画像已变更或过期，请重新打开。', TCM_BUSY:'还有一轮正在处理，请稍后再试。', TCM_GENERATION_FAILED:'模型或证据检查未通过，未发送回复，本轮未写入画像。',
  TCM_SIMULATION_ONLY:'请用简短的虚构情境，去掉姓名、账号、链接或联系方式。',
  TCM_SESSION_EXPIRED:'会话已过期，请清空后重新开始。',UNAUTHENTICATED:'请重新登录。',
};
function node(tag,text,cls='') {
  const item=document.createElement(tag);
  item.className=cls;
  if (text) item.textContent=text;
  return item;
}
function button(text,click) {
  const b=node('button',text);
  b.type='button';
  b.onclick=click;
  return b;
}
async function request(path,body) {
  if (token && token!==localStorage.getItem(tokenKey)) { location.reload();throw Error('账号已变化'); }
  const res=await fetch(path,{method:body?'POST':'GET',headers:{'content-type':'application/json',
    ...(token?{authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
  const data=await res.json();
  if (!res.ok) {
    if (res.status===401 && token) signOut();
    throw Object.assign(Error(errors[data.code] || '无法完成请求，请检查本机服务。'),{trace:data.trace});
  }
  return data;
}
function signOut() {
  token=null;
  localStorage.removeItem(tokenKey);
  location.reload();
}
window.addEventListener('storage',e=>{if (!e.key || e.key===tokenKey) location.reload();});
$('logout').onclick=async()=>{try{await request('/auth/logout',{});}finally{signOut();}};
function tab(shelf) {
  $('shelf').hidden=!shelf;
  $('chat').hidden=shelf;
  $('shelfTab').classList.toggle('selected',shelf);
  $('chatTab').classList.toggle('selected',!shelf);
  if (shelf) $('query').focus();
}
$('shelfTab').onclick=()=>tab(true);
$('chatTab').onclick=()=>tab(false);
async function wikiPage(page){
  const ticket=++revision;
  tab(true);
  try{
    const {page:p}=await request('/admin/tcm/wiki',{page});
    if(ticket!==revision) return;
    const target=$('result');
    $('pager').replaceChildren();
    target.replaceChildren(node('h3',p.topics.join(' · ')),node('small','Wiki · '+p.id));
    for(const s of p.sources) target.append(node('p',s.path+' · 第 '+s.start+'–'+s.end+' 行'));
    target.append(node('h3',p.excerpts.length?'可检索摘录候选':'仅供本地查阅'));
    for(const e of p.excerpts) target.append(node('p',e.text));
    target.append(node('h3','原文'),node('p',p.body),node('h3','相关页'));
    for(const id of p.links) target.append(button('查看 '+id.slice(2,10),()=>wikiPage(id)));
    target.scrollTop=0;
  }catch(e){$('result').textContent=e.message;}
}
async function read(data,file=null) {
  const ticket=++revision;
  tab(true);
  const target=$('result');
  $('pager').replaceChildren();
  target.textContent='检索中…';
  try {
    const wiki=!file && $('wikiView').checked;
    const {hits}=await request('/admin/tcm/'+(file?'page':wiki?'wiki':'search'),data);
    if (ticket!==revision) return;
    target.replaceChildren(node('h3',file ? file.path : '相关片段 · '+hits.length));
    if (!hits.length) target.append(node('p',file?'没有更多可阅读片段。':'没查到相近内容。可尝试两个字以上的词语。'));
    for (const hit of hits) {
      const row=node('div','','hit');
      if(wiki) row.append(node('small',hit.source.path+' · 第 '+hit.source.start+' 行'),button(hit.topics.join(' · ')+' · '+hit.excerpts+' 条候选',()=>wikiPage(hit.id)));
      else row.append(node('small',(hit.path||file.path)+' · 第 '+hit.start+'–'+hit.end+' 行'),node('p',hit.body));
      target.append(row);
    }
    target.scrollTop=0;
    if (file) for (const [label,step] of [['上一页',-8],['下一页',8]]) {
      const change=button(label,()=>read({file:file.id,start:data.start+step},file));
      change.disabled=step>0 ? hits.length<8 : !data.start;
      $('pager').append(change);
    }
  } catch(e) { if (ticket===revision) target.textContent=e.message; }
}
$('search').onsubmit=e=>{e.preventDefault();read({text:$('query').value});};
function inspect(profile,sources,search,trace) {
  $('pipeline').replaceChildren(trace?piTrace.render(trace,true):node('p','发一条模拟消息即可查看检索、生成和校验步骤。'));
  const memory=$('memory'),quotes=$('quotes');
  memory.replaceChildren();
  quotes.replaceChildren();
  if (!profile) {
    memory.append(node('p','还没有自述。可以在下一轮纠正时间或补充细节。'));
    quotes.append(node('p','选择 AI 气泡下的“查看依据”，回看当轮的画像与引用。'));
    return;
  }
  const field=(k,v)=>{
    const row=node('div','','fact');
    row.append(node('b',k),v);
    memory.append(row);
  };
  field('渠道',profile.channel);
  if(search) field('Wiki 检索',search);
  for (const [name,fact] of Object.entries(profile.slots)) field(name,fact.value);
  for (const k of profile.pending) field('待确认',k);
  for (const v of profile.needs) field('原话',v.value);
  for (const v of profile.preferences) field('偏好',v.value);
  if (!sources.length) quotes.append(node('p','本轮由本地规则处理，未调用模型。'));
  for (const r of sources) {
    const item=node('div','','quote');
    item.append(node('b',r.title),node('p',r.text));
    if (r.line) {
      item.append(node('small',r.source+' · 第 '+r.line+' 行'), button('在库中查阅',()=>{
        if(r.page) return wikiPage(r.page);
        $('query').value=r.text;
        read({text:r.text});
      }));
    } else if (r.source.startsWith('https://')) {
      const link=node('a','查看公开来源 ↗');
      link.href=r.source;
      link.rel='noopener noreferrer';
      link.target='_blank';
      item.append(link);
    } else item.append(node('small','服务规则与民俗补充'));
    quotes.append(item);
  }
}
function message(label,text,customer=false) {
  const item=node('div','','bubble'+(customer?' customer':''));
  item.append(node('small',label),node('p',text));
  $('flow').append(item);
  return item;
}
function profiles(rows,selected=''){
  $('persona').replaceChildren(new Option('新建画像',''));
  for(const row of rows) $('persona').append(new Option('模拟用户 '+row.id.slice(0,6)+' · 第 '+row.rev+' 版',row.id));
  $('persona').value=selected;
}
$('remember').onchange=$('persona').onchange=()=>update();
$('removeProfile').onclick=async()=>{
  if(pending || !$('persona').value || !confirm('永久删除选中的模拟画像？')) return;
  pending=true;update();
  try{
    const result=await request('/admin/tcm/profile/delete',{profile:$('persona').value});
    profiles(result.profiles);
    $('status').textContent='已删除本机画像。';
  }catch(e){$('status').textContent=e.message;}
  finally{pending=false;update();}
};
function update() {
  $('remember').disabled=pending || !!session;
  $('persona').disabled=pending || !!session || !$('remember').checked;
  $('removeProfile').disabled=$('persona').disabled || !$('persona').value;
  for (const id of ['submit','question','invite','join','reset','confirm']) $(id).disabled=pending;
  $('invite').hidden=!session?.canOptIn;
  $('join').hidden=!session?.pending;
  $('ask').hidden=!!session?.stopped;
  $('flow').scrollTop=$('flow').scrollHeight;
}
async function act(type,invitation=false) {
  if (!ready || pending) return;
  const text=invitation?$('invite').textContent:$('question').value.trim();
  if (type==='chat' && !text) return;
  if (type==='chat' && !$('confirm').reportValidity()) return;
  pending=true;
  $('status').textContent=type==='chat'?'正在核对本轮资料并生成回答…':'处理中…';
  update();
  try {
    const r=type==='forget' && !session ? {} : await request('/admin/tcm/'+type,{id:session?.id,
      ...(type==='chat'?{text,simulation:$('confirm').checked,invitation,remember:$('remember').checked,profile:$('persona').value}:{})});
    if (type==='forget') {
      session=null;
      $('flow').replaceChildren(welcome);
      $('question').value='';
      $('confirm').checked=$('remember').checked=false;
      profiles((await request('/admin/tcm/profiles')).profiles);
    } else if (type==='join') {
      session=r;
      $('flow').append(node('p','你已确认进入模拟一对一，可以继续提问。','system'));
    } else {
      session=r;
      welcome.remove();
      message('用户',text,true);
      if (r.message) {
        if(r.stored && ![...$('persona').options].some(o=>o.value===r.stored)) $('persona').append(new Option('模拟用户 '+r.stored.slice(0,6),r.stored));
        if(r.stored) $('persona').value=r.stored;
        const bubble=message(r.local?'AI · 本地规则':'AI · 基于资料生成',r.message);
        bubble.append(button('查看依据 · '+r.sources.length+'　Trace',()=>{
          inspect(r.profile,r.sources,r.search,r.trace);
          if (innerWidth<=760) $('memory').scrollIntoView({block:'center'});
        }));
      } else $('flow').append(node('p','本轮没有发送消息，已停止触达。','system'));
      if (!invitation) $('question').value='';
    }
    inspect(r.profile,r.sources||[],r.search,r.trace);
    $('status').textContent=session?.stopped?'本次会话已结束。清空后可以重新开始。':'';
  } catch(e) {
    $('status').textContent=e.message;
    if(e.trace) inspect(null,[],null,e.trace);
    if (type==='forget') location.reload();
  } finally {pending=false;update();}
}
const welcome=$('welcome');
for (const text of ['《内经》中的五味指什么？','我刚下夜班，躺了一个多小时才睡着。去看中医怎么说？','这几天午饭吃几口就饱，要记什么？','听说过起居有常，我常上夜班，怎么理解？','掌心中间有条横线，民间叫什么？']) {
  $('ideas').append(button(text,()=>{$('question').value=text;$('question').focus();}));
}
$('ask').onsubmit=e=>{e.preventDefault();act('chat');};
$('question').onkeydown=e=>{
  if (e.key==='Enter' && !e.shiftKey && !e.isComposing) {e.preventDefault();$('ask').requestSubmit();}
};
$('reset').onclick=()=>act('forget');
$('invite').onclick=()=>act('chat',true);
$('join').onclick=()=>act('join');
async function enter(credentials) {
  try {
    if (credentials) {
      const result=await request('/auth/login',credentials);
      if (result.user.role!=='admin') throw Error(errors.ADMIN_REQUIRED);
      token=result.token;
      localStorage.setItem(tokenKey,token);
      $('login').reset();
    }
    const {summary,files,model,profiles:rows}=await request('/admin/tcm/library');
    $('counts').textContent=summary.files+' 份文件  ·  '+summary.passages.toLocaleString('zh-CN')+' 个检索片段';
    profiles(rows);
    $('policy').textContent='Pi Agent · '+model+'。共 '+summary.wiki.pages+' 个 Wiki 页面，'+summary.wiki.eligible+' 页包含摘录候选。问答会根据问题和画像筛选引文。会话闲置 30 分钟后过期。选中保存后，最近 6 条相关自述保存在本机，可在新会话中选择或删除。请仅使用虚构资料。';
    $('files').replaceChildren();
    for (const f of files) {
      const entry=button(f.category+' · '+f.path.split('/').at(-1),()=>read({file:f.id,start:0},f));
      entry.title=f.path;
      $('files').append(entry);
    }
    $('result').textContent='选择左侧资料，或搜索一条原文。';
    $('gate').hidden=true;
    $('logout').hidden=$('studio').hidden=false;
    inspect();
    ready=true;
    const wiki=new URLSearchParams(location.search).get('wiki');
    if(/^p-[a-f0-9]{20}$/.test(wiki||'')) await wikiPage(wiki);
  } catch(e) { $('notice').textContent=e.message; }
}
$('login').onsubmit=e=>{e.preventDefault();enter(Object.fromEntries(new FormData(e.target)));};
$('demo').onclick=()=>enter({username:'admin',password:'local-demo'});
request('/health').then(data=>{$('demo').hidden=data.authMode!=='demo';}).catch(()=>{});
if (token) enter();
