const $ = id => document.getElementById(id);
const tokenKey = 'eval-trace-token';
let token = localStorage.getItem(tokenKey), items = [], current, busy = false, dirty = false;
const form = $('annotation');
const errors = {
  INVALID_CREDENTIALS:'账号或密码有误。', UNAUTHENTICATED:'登录已过期，请重新登录。',
  REVIEWER_REQUIRED:'当前账号没有审核权限。请切换到审核员或管理员账号。',
  REVIEW_EVIDENCE_INCOMPLETE:'缺少可核验的原始输入或输出。请跳过并检查来源。',
  REVIEW_CLOSED:'这条记录已完成审核，请刷新队列。', STALE_REVIEW:'标注已在其他窗口变更。请复制当前内容后刷新。',
  REVIEW_SOURCE_CHANGED:'原始材料已变化，不能合并这两次判断。',
  REVIEW_REDACTION_REQUIRED:'请移除标注中的密钥、个人路径或联系方式后再保存。',
  ASSERTION_TOO_WEAK_PASSED_ON_BADCASE:'原回复也能通过这项检查。请核对 AI 已发送的原文、重复次数或遗漏的内容。',
  ASSERTION_REJECTED_CORRECTED_OUTPUT:'修正示例未通过这项检查。请核对原文片段和修正示例。',
  REVIEWED_DATASET_EMPTY:'还没有可以导出的标注。', CONFLICTING_DUPLICATE_INPUT:'同一份材料有不同标注，请先核对。'
};
function node(tag,text,cls) {
  const n=document.createElement(tag);
  if (text!==undefined) n.textContent=text;
  if (cls) n.className=cls;
  return n;
}
function notice(text='',bad=false) {
  $('notice').hidden=!text;
  $('notice').textContent=text;
  $('notice').className=bad?'error':'';
}
function reset() {
  localStorage.removeItem(tokenKey);
  token=null;
  location.reload();
}
async function request(path,body) {
  if (token && token!==localStorage.getItem(tokenKey)) throw Error('账号已切换，请刷新页面。');
  const r=await fetch(path,{method:body?'POST':'GET',headers:{'content-type':'application/json',
    ...(token?{authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
  const d=await r.json();
  if (!r.ok) {
    if (r.status===401 && token) reset();
    throw Error(errors[d.code] || '操作未完成，请重试。'+(d.code || ''));
  }
  return d;
}
async function act(fn) {
  if (busy) return;
  busy=true;
  notice();
  $('confirmError').textContent='';
  document.body.setAttribute('aria-busy','true');
  form.inert=true;
  $('confirm').disabled=true;
  try { await fn(); }
  catch(e) {
    if ($('modal').open) $('confirmError').textContent=e.message;
    else notice(e.message,true);
  } finally {
    busy=false;
    form.inert=false;
    $('confirm').disabled=false;
    document.body.removeAttribute('aria-busy');
  }
}
function fields() {
  const verdict=form.elements.verdict.value;
  const ratings=Object.fromEntries([...$('dimensions').querySelectorAll('select')].filter(s=>s.value!=='').map(s=>[s.name,Number(s.value)]));
  return {...(Object.keys(ratings).length ? {ratings} : {}),verdict:verdict===''?null:Number(verdict),openNote:$('openNote').value,
    ...(!$('problem').hidden?Object.fromEntries(['primaryFailure','correctedOutput','check','phrase'].map(id=>[id,$(id).value])):{})};
}
function submission() {
  const {id,binding,revision}=current;
  return {id,binding,revision,fields:fields()};
}
function adjust() {
  const fail=form.elements.verdict.value==='0' && !current.independent;
  $('problem').hidden=!fail;
  for (const f of $('problem').querySelectorAll('textarea,select')) f.required=fail;
  const include=$('check').value==='include';
  $('phraseLabel').textContent=include?'示例中应包含的关键短语':'AI 回复中的原文片段';
  $('hint').textContent=include?'取自修正示例。只填写必须逐字出现的内容。':'逐字检查。可选中气泡内的部分文字，再点击引用。';
  $('outcome').textContent=current.independent?'独立复核会与首次判断分开保存。存在分歧时暂不纳入校准。':
    fail?'确认后将验证原回复和修正示例，自动生成回归用例，并保留一条校准候选。':'确认后将保留一条校准候选，等待另一位审核者独立复核。';
}
function changed() {
  adjust();
  dirty=true;
  $('state').textContent='尚未保存';
}
async function save() {
  if (!current || !dirty) return;
  const result=await request('/reviews/draft',submission());
  current.revision=result.revision;
  dirty=false;
  $('state').textContent='草稿已保存';
  items.find(i=>i.id===current.id).hasDraft=true;
  renderQueue();
}
function renderQueue() {
  const list=$('queue');
  list.replaceChildren();
  items.forEach((item,i)=>{
    const btn=node('button');
    btn.append(node('b',String(i+1).padStart(2,'0')),node('span',item.hasDraft?'草稿':'待标注'));
    btn.setAttribute('aria-pressed',String(item.id===current?.id));
    btn.onclick=()=>act(async()=>{ await save(); await openItem(i); });
    list.append(btn);
  });
}
function bubble(row) {
  const {role,text,kind,delivery,at}=row;
  const ai=role==='ai' && delivery==='sent';
  const date=at && Number.isFinite(Date.parse(at)) ? new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'
  }).format(new Date(at)):'';
  if (role==='system') return node('p',[date,'渠道记录',text].filter(Boolean).join(' · '),'receipt');
  const label=ai?'AI':role==='user'?(kind==='post'?'用户 · 原帖':'用户'):delivery==='not-sent'?'AI 草稿 · 未发送':'AI 草稿 · 待核实';
  const rowEl=node('article',undefined,ai?'ai':role==='user'?'human':'unsent');
  const header=node('div',undefined,'meta'), message=node('p',text);
  header.append(node('strong',label),node('time',date));
  if (ai && !current.independent) {
    const quote=node('button','引用');
    quote.onmousedown=e=>e.preventDefault();
    quote.onclick=()=>{
      if (busy) return;
      const selection=getSelection();
      const part=message.contains(selection.anchorNode) && message.contains(selection.focusNode)?selection.toString().trim():'';
      if (form.elements.verdict.value!=='0') {
        notice('请先独立选择“不通过”，再引用问题片段。');
        return;
      }
      $('phrase').value=part || text;
      $('phrase').focus();
      changed();
    };
    header.append(quote);
  }
  rowEl.append(header,message);
  return rowEl;
}
function renderMaterial(detail,index) {
  $('title').textContent='样本 '+String(index+1).padStart(2,'0')+'　/　对话记录';
  const body=$('conversation');
  body.replaceChildren();
  const {input,output,messages}=detail;
  if (messages?.length) {
    const data=JSON.parse(input.text);
    $('source').textContent=({douyin:'抖音',xiaohongshu:'小红书',bilibili:'B 站'}[data.platform] || '平台')+' · 模拟会话 · 北京时间';
    const facts=node('details');
    facts.append(node('summary','业务条件与原始回执'),node('pre',JSON.stringify(data.campaign,null,2)),node('pre',output.split('\n')[0]));
    body.append(facts,...messages.map(bubble));
  } else {
    $('source').textContent=messages?'历史模拟记录':'文本任务';
    body.append(bubble({role:'user',text:input.text}));
    if (input.revision) body.append(bubble({role:'user',text:input.revision}));
    for (const a of input.attachments || []) {
      const file=node('details');
      file.append(node('summary',a.path),node('pre',a.content || '附件内容不可用'));
      body.append(file);
    }
    if (messages) body.append(node('pre',output));
    else if (output) body.append(bubble({role:'ai',text:output,delivery:'sent'}));
    else body.append(node('p','没有可供标注的输出，请跳过。','receipt'));
  }
  body.scrollTop=0;
}
function showDimensions({assessment,draft}) {
  const box=$('dimensions');
  box.hidden=!assessment;
  box.open=!!draft?.ratings;
  box.replaceChildren();
  if (!assessment) return;
  const levels={high:'高',medium:'中',low:'低',unknown:'未知'};
  const values=assessment.intents.map((r,i)=>'第 '+(i+1)+' 轮　'+r.map(k=>levels[k] || '未知').join(' / '));
  box.append(node('summary','逐项标注 · 可选'),node('p','AI 当时记录的意愿，依次为沟通、进入私域、购买。'),
    node('pre',values.join('\n')));
  for (const {id,title,instruction} of assessment.dimensions) {
    const label=node('label',title);
    const select=node('select');
    select.name=id;
    for (const [value,text] of [['','暂不判断'],['1','合格'],['0.5','需改进'],['0','不合格']])
      select.add(new Option(text,value));
    select.value=String(draft?.ratings?.[id] ?? '');
    label.append(select);
    box.append(label,node('p',instruction,'tip'));
  }
}
async function openItem(index) {
  const item=items[index];
  const d=await request('/reviews/items/'+encodeURIComponent(item.id));
  current=d;
  renderQueue();
  renderMaterial(d,index);
  form.reset();
  showDimensions(d);
  for (const [k,v] of Object.entries(d.draft || {})) {
    if (k==='verdict' && v!==null) form.elements.verdict.value=String(v);
    else if ($(k)) $(k).value=v;
  }
  $('instruction').textContent=d.rubric.instruction;
  $('purpose').textContent=d.independent?'独立复核':'我的标注';
  $('state').textContent=d.draft?'已恢复草稿':'待填写';
  $('editor').scrollTop=0;
  $('skip').disabled=items.length<2;
  $('preview').disabled=!d.output?.trim();
  adjust();
  dirty=false;
  $('thread').hidden=form.hidden=false;

}
async function refresh(preferred) {
  await save();
  const q=await request('/reviews/queue');
  current=null;
  items=q.items;
  const total=q.completed+items.length;
  $('left').textContent=items.length;
  $('count').textContent=q.completed+' / '+total;
  $('progress').max=total || 1;
  $('progress').value=q.completed;
  $('empty').hidden=!!items.length;
  $('thread').hidden=form.hidden=true;
  $('conversation').replaceChildren();
  form.reset();
  renderQueue();
  if (items.length) await openItem(Math.max(0,items.findIndex(i=>preferred ? i.id===preferred : i.hasDraft)));
  else {
    $('empty').querySelector('h2').textContent=total?'本轮审核已完成':'暂无待审样本';
    $('emptyText').textContent=total?'已保存 '+total+' 次判断。你可以稍后刷新，查看新样本。':'提交任务反馈，或导入获客评测并抽检成功会话后再来。';
  }
}
form.oninput=changed;
$('save').onclick=()=>act(async()=>{ await save(); if (current.revision) notice('草稿已保存，仅自己可见。'); });
$('skip').onclick=()=>act(async()=>{
  await save();
  await openItem((items.findIndex(i=>i.id===current.id)+1)%items.length);
});
form.onsubmit=e=>{
  e.preventDefault();
  if (!current || busy) return;
  const f=fields();
  const summary=$('summary');
  summary.replaceChildren();
  const line=(key,value)=>summary.append(node('strong',key),node('p',value));
  line('结论',f.verdict?'通过':'不通过');
  for (const select of $('dimensions').querySelectorAll('select')) {
    if (select.value) line(current.assessment.dimensions.find(d=>d.id===select.name).title,select.selectedOptions[0].textContent);
  }
  line('判断依据',f.openNote);
  if (f.primaryFailure) {
    line('首个问题',$('primaryFailure').selectedOptions[0].textContent);
    line('合格回复示例',f.correctedOutput);
    line($('check').selectedOptions[0].textContent,f.phrase.trim());
  }
  summary.append(node('p',$('outcome').textContent,'tip'));
  $('confirmError').textContent='';
  $('modal').showModal();
};
$('edit').onclick=()=>$('modal').close();
$('confirm').onclick=()=>act(async()=>{
  const next=items[items.findIndex(i=>i.id===current.id)+1]?.id;
  const receipt=await request('/reviews/confirm',{...submission(),confirmed:true});
  const message=current.independent?'独立复核已记录。':receipt.regression?'已生成回归用例 '+receipt.caseId.slice(0,14)+'，红绿验证通过。已保存校准候选。':'已保存通过标注和校准候选。';
  dirty=false;
  $('modal').close();
  await refresh(next);
  notice(message);
  window.scrollTo(0,0);
});
$('refresh').onclick=$('reload').onclick=()=>act(()=>refresh());
window.onbeforeunload=e=>{if (dirty) {e.preventDefault();e.returnValue=true;}};
window.addEventListener('storage',e=>{ if (e.key===tokenKey || e.key===null) {dirty=false;location.reload();} });
function download(data,name) {
  const a=node('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
  a.download=name+'.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function tab(assets) {
  $('workspace').hidden=assets;
  $('assets').hidden=!assets;
  for (const id of ['assetsTab','reviewTab']) $(id).removeAttribute('aria-current');
  $(assets?'assetsTab':'reviewTab').setAttribute('aria-current','page');
}
$('reviewTab').onclick=()=>act(async()=>{tab(false);await refresh(current?.id);});
$('assetsTab').onclick=()=>act(async()=>{
  await save();
  const {sets}=await request('/admin/review-sets');
  tab(true);
  $('groups').replaceChildren();
  if (!sets.length) $('groups').append(node('p','暂无盲审标注。完成第一条标注后，这里会显示校准进度。'));
  for (const g of sets) {
    const card=node('article'), t=g.rubric;
    card.append(node('h2',t.id+' / v'+t.version),node('p',t.instruction),
      node('p','已标注 '+g.count+'　待复核 '+g.waiting+'　有分歧 '+g.disputed+'　不计入 '+g.excluded),
      node('strong','可用于校准 '+g.total+' / 50　通过 '+g.positive+' / 20　不通过 '+g.negative+' / 20'));
    const rubric=node('button','下载评判标准','secondary'),records=node('button','下载独立复核集','secondary');
    rubric.onclick=()=>download(t,t.id+'-rubric');
    records.disabled=!g.total;
    records.onclick=()=>act(async()=>download(await request('/admin/review-sets/'+g.id),t.id+'-reviews'));
    card.append(rubric,records);
    $('groups').append(card);
  }
});
for (const [id,target] of [['candidates','calibration'],['regressions','regression']]) {
  $(id).onclick=()=>act(async()=>download(await request('/admin/dataset/export',{target,datasetVersion:'1.0.0'}),target));
}
async function enter() {
  const {user}=await request('/auth/me');
  if (!['admin','reviewer'].includes(user.role)) throw Error(errors.REVIEWER_REQUIRED);
  $('start').hidden=true;
  $('account').hidden=false;
  $('who').textContent=user.username;
  $('switch').hidden=$('console').hidden=user.role!=='admin';
  tab(false);
  await refresh();
}
async function login(details) {
  const result=await request('/auth/login',details);
  token=result.token;
  localStorage.setItem(tokenKey,token);
  $('login').reset();
  await enter();
}
$('login').onsubmit=e=>{e.preventDefault();act(()=>login(Object.fromEntries(new FormData(e.target))));};
$('demo').onclick=()=>act(()=>login({username:'admin',password:'local-demo'}));
$('logout').onclick=()=>act(async()=>{await save();await request('/auth/logout',{});reset();});
act(async()=>{
  const info=await request('/health');
  $('demo').hidden=info.authMode!=='demo' || !['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  $('start').hidden=false;
  if (token) await enter();
});
