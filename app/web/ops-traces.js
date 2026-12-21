'use strict';
// Reuse the operations console's authenticated client and detail drawer.
function retrievalDetails({profile,cited,archive,query,revision}) {
  const box=el('details','spans',el('summary','','当轮画像与依据 · '+cited.length+' 条引用'));
  box.append(sub(profile.stage+' · '+profile.channel));
  if(query) box.append(sub('Pi · kb_search · '+query+' · Wiki '+revision.slice(0,12)));
  for (const [k,v] of Object.entries(profile.slots)) box.append(sub(k+' · '+v.value+'　'+v.evidence_ref));
  for (const k of profile.pending || []) box.append(sub('待确认 · '+k));
  for (const fact of profile.needs) box.append(el('p','','用户自述 · '+fact.value),sub(fact.evidence_ref));
  for (const fact of profile.preferences) box.append(el('p','','沟通偏好 · '+fact.value),sub(fact.evidence_ref));
  for (const {title,source,line} of cited)
    box.append(el('b','',title),sub(line ? source+' · 第 '+line+' 行' : source==='supplement' ? '服务说明' : source));
  box.append(sub('资料包 '+archive.slice(0,12)));
  return box;
}

function callBreakdown(execution) {
  if (execution.runtime==='local-rule') return sub('本地规则执行，没有调用模型');
  const calls = execution.providerCalls;
  if (!calls?.length) return sub('未记录上游分段耗时');
  const upstream = calls.reduce((sum,c)=>sum+c.totalMs,0);
  const local = Math.max(0,execution.elapsedMs-upstream);
  const box = el('details','spans',el('summary','',calls.length+' 次模型请求 · 网关内 '+seconds(upstream)+' · 其余 '+seconds(local)));
  for (const [i,c] of calls.entries()) {
    const bar = el('progress');
    bar.max = Math.max(1,execution.elapsedMs);
    bar.value = c.totalMs;
    bar.setAttribute('aria-label','请求 '+(i+1)+' 占决策总时长');
    box.append(row('请求 '+(i+1)+'　+'+c.offsetMs+' ms',bar,tag(seconds(c.totalMs),c.status===200 && c.complete?'teal':'red')),
      sub('等待响应头 '+seconds(c.headersMs)+'　接收响应体 '+seconds(c.bodyMs)+'　HTTP '+(c.status??'未知')));
  }
  box.append(sub('网关内计时包含网络。流式和非流式的响应头含义不同，无法单独推算供应商排队或推理用时。'));
  return box;
}

function traces() {
  const root = div('trace-index',panel(sub('读取最近的决策记录…')));
  const active = token;
  run(async()=>{
    const result = await request('/admin/ops/traces?view=quality');
    if (token!==active || !root.isConnected) return;
    if (!result.rows.length) {
      root.replaceChildren(panel(title('还没有 Trace'),sub('导入一批获客模拟，或在主应用完成一次任务后刷新。')));
      return;
    }
    const search = el('input');
    search.type = 'search';
    search.placeholder = '搜索对话、检索词、Trace 或节点 ID';
    search.setAttribute('aria-label',search.placeholder);
    const list = div('');
    let page = 0;
    function select(name,options) {
      const field = el('select');
      field.setAttribute('aria-label',name);
      field.add(new Option(name,''));
      for (const [key,label] of options) field.add(new Option(label,key));
      field.onchange = resetPage;
      return field;
    }
    const source = select('全部平台',Object.entries({...channels,runtime:'主应用'}));
    const versions = [...new Set(result.rows.map(r=>r.version).filter(Boolean))].sort();
    const version = select('全部版本',versions.map(v=>[v,v]));
    const latest=result.rows.filter(r=>r.quality && r.route).sort((a,b)=>b.at-a.at)[0];
    if(latest?.version) version.value=latest.version;
    const group = select('全部状态',[['failed','执行失败'],['flagged','L1 未通过'],['measured','已记录请求耗时'],
      ['coverage','画像缺原话依据'],['l2','L2 需复核'],['missing','L2 缺初评'],['l3','L3 缺复跑'],['unstable','L3 复跑有失败'],['skipped','未调用 Wiki'],
      ['wiki','查过 Wiki'],['retrieval','召回或筛选需检查'],['wiki_uncited','有动态摘录未引用'],['draft_blocked','曾拦截草稿']]);
    const matches=r=>{
      if(!group.value) return true;
      if(group.value==='measured') return r.calls>0;
      if(group.value==='coverage') return r.quality?.unsupported>0;
      if(group.value==='l2') return ['review','disputed','incomplete'].includes(r.quality?.l2);
      if(group.value==='missing') return r.quality?.l2==='missing';
      if(group.value==='l3') return r.quality?.trials<3;
      if(group.value==='unstable') return r.quality?.trials>=3 && r.quality.successes<r.quality.trials;
      if(group.value==='skipped') return ['service','local'].includes(r.route);
      if(group.value==='wiki') return r.route==='wiki' && r.tools>0;
      if(group.value==='retrieval') return r.signals?.some(s=>['no_matches','all_filtered','anchors_only','rank_cutoff','focus_filtered','focus_not_recalled'].includes(s));
      return r[group.value] || r.signals?.includes(group.value);
    };
    const order = select('最慢优先',[['latest','最新优先']]);
    const action = {offer_benefit:'发放福利',invite_private:'邀请进入私域',schedule_followup:'预约跟进',stop_contact:'停止联系',
      provide_value:'回应需求',handoff:'转人工',send_simulated_message:'发送消息',ask_clarification:'澄清需求'};
    search.oninput = resetPage;
    function open(r,node){
      const sample=result.rows.find(v=>v.version===r.version && v.quality?.cited>0 && v.route==='wiki');
      return inspect(r.id,channels[r.platform]||'Trace','trace',r.event,{node,example:sample?()=>open(sample):null});
    }
    function resetPage() { page = 0; draw(); }
    function draw() {
      const needle = search.value.trim().toLowerCase();
      const visible = result.rows.filter(r=>(!source.value || source.value===r.platform) && (!version.value || r.version===version.value) &&
        matches(r) &&
        (!needle || [r.id,r.lead,r.run,r.event,r.quality?.question,r.quality?.answer,r.quality?.query,...(r.quality?.ids||[])]
          .some(value=>value?.toLowerCase().includes(needle))));
      visible.sort((a,b)=>order.value==='latest'?b.at-a.at:(b.elapsedMs??-1)-(a.elapsedMs??-1));
      const times = visible.map(r=>r.elapsedMs).filter(Number.isFinite).sort((a,b)=>a-b);
      const percentile = p=>qualityView.time(times[Math.ceil(times.length*p)-1]);
      const size = 15, offset = page*size, displayed = visible.slice(offset,offset+size);
      const headers = ['来源与场景','用户输入','AI 输出或处置','知识库','会话评测','耗时','定位'];
      const body = el('tbody');
      for (const r of displayed) {
        const name = [channels[r.platform] || '主应用',people[r.scenario]].filter(Boolean).join(' · ');
        const q=r.quality;
        const cells = [div('trace-key',el('strong','',name),sub([r.version,'第 '+r.step+' 轮'].filter(Boolean).join(' · ')),sub(fmt(r.at))),
          div('q-preview',q?qualityView.question(q):'未提供输入'),
          div('q-preview',q?qualityView.answer(q):action[r.action]||r.status||'未提供输出'),
          qualityView.route(r),q?qualityView.badges(q):tag(r.failed?'执行失败':'无会话评测',r.failed?'red':''),
          div('',el('strong','',qualityView.time(r.elapsedMs)),sub(r.calls==null?'':'模型 '+r.calls+' 次')),
          button('查看链路 →',()=>open(r,q?.ids.find(k=>needle && k.toLowerCase()===needle)),'link')];
        cells[0].title = [r.id,r.run,r.lead].filter(Boolean).join('\n');
        if(q?.unsupported) cells[1].append(tag(q.unsupported+' 条自述待核对','amber'));
        if(r.signals?.length) cells[0].append(sub(piTrace.issues[r.signals[0]]));
        body.append(el('tr','',...cells.map((node,i)=>{
          const cell = el('td','',node);
          if (i!==0 && i!==headers.length-1) cell.dataset.title = headers[i];
          return cell;
        })));
      }
      const navigate = delta=>{ page+=delta; draw(); };
      list.replaceChildren(...qualityView.summary(visible),
        panel(div('heading',title('决策明细'),inline(sub(visible.length?(offset+1)+'–'+(offset+displayed.length)+' / '+visible.length:'0 条'),
          button('上一页',()=>navigate(-1),'',!page),button('下一页',()=>navigate(1),'',offset+size>=visible.length))),
          sub(times.length+' 轮有计时　中位耗时 '+percentile(.5)+'　P95 耗时 '+percentile(.95)+'　执行失败 '+visible.filter(r=>r.failed).length+' 轮'),
          visible.length ? div('table q-table',el('table','',el('thead','',el('tr','',...headers.map(h=>el('th','',h)))),body)) : sub('没有匹配的记录，请调整筛选条件。')));
    }
    root.replaceChildren(panel(div('trace-filters',search,source,version,group,order),
      sub('当前账号最近 50 个获客批次和 200 个主应用步骤。按版本筛选，时间为北京时间。')),list);
    const params=new URLSearchParams(location.search);
    const target=result.rows.find(r=>r.id===params.get('trace') && (!params.get('event') || r.event===params.get('event')));
    if(target) version.value=target.version||'';
    draw();
    if(target && !$('detail').open) await open(target,params.get('node'));
    else if(!target && !$('detail').open && /^[a-f0-9]{32}$/.test(params.get('trace')||'')){
      await inspect(params.get('trace'),'Trace','trace',params.get('event'),{node:params.get('node')});
    }
  });
  return [root];
}

function compare() {
  const root=div('paired',panel(sub('正在匹配同一用户的两次对话…')));
  const active=token;
  run(async()=>{
    const {groups}=await request('/admin/ops/comparisons');
    if (active!==token || !root.isConnected) return;
    if (!groups.length) {
      root.replaceChildren(panel(title('还没有可配对的版本'),sub('导入两版使用同一批用户、帖子与业务配置的模拟结果后，在这里并排查看。')));
      return;
    }
    const requested=new URLSearchParams(location.search).get('pair');
    const versions=el('select'),person=el('select'),filterBy=el('select');
    for (const [select,name] of [[versions,'对比版本'],[person,'选择用户'],[filterBy,'筛选对话']]) select.setAttribute('aria-label',name);
    for (const [i,g] of groups.entries()) versions.add(new Option(g.before+' → '+g.after,i));
    const selected=groups.findIndex(g=>g.pairs.some(p=>p.after.trace===requested));
    versions.selectedIndex=selected<0?groups.length-1:selected;
    const tests=[
      ['全部用户',()=>true],
      ['首句提群有变化',p=>p.before.opening!==null && p.after.opening!==null && p.before.opening!==p.after.opening],
      ['L1 失败',p=>!p.before.l1 || !p.after.l1],
      ['L2 有疑点',p=>p.before.l2===false || p.after.l2===false],
      ['L2 缺少有效评分',p=>p.before.l2===null || p.after.l2===null],
      ...Object.entries(channels).map(([key,name])=>[name,p=>p.platform===key])];
    tests.forEach(([name],i)=>filterBy.add(new Option(name,i)));
    const stats=div('stats'),content=div('grid'),count=sub('');
    let revision=0, matched=[];
    const previous=button('上一位',()=>move(-1)),next=button('下一位',()=>move(1));
    function move(delta) { person.selectedIndex+=delta; return show(); }
    function side(trace,item,name) {
      const first=trace.steps[0]?.execution?.elapsedMs;
      const labels=inline(tag(item.l1?'L1 通过':'L1 失败',item.l1?'teal':'red'),
        tag(item.l2===null?'L2 缺有效评分':item.l2?'L2 未见疑点':'L2 有疑点',item.l2?'teal':'amber'),
        item.opening===true?tag('首句提群','amber'):null);
      const failures=trace.steps.filter(s=>s.failed);
      return panel(div('heading',title(name+' · '+item.version),button('查看 Trace',()=>inspect(item.trace, name,'trace'),'link')),
        labels,sub('首轮 '+seconds(first)+'　共 '+trace.steps.length+' 次决策'),...conversation(trace),
        ...failures.map(s=>div('notice',s.error || '有一轮决策未通过')),
        inline(button('归因线索',()=>inspect(item.trace,name,'findings')),button('评分依据',()=>inspect(item.trace,name,'scores'))));
    }
    async function show() {
      const index=person.selectedIndex, ticket=++revision, pair=matched[index];
      previous.disabled=index<=0;
      next.disabled=index<0 || index>=matched.length-1;
      count.textContent='匹配 '+matched.length+' 人';
      content.replaceChildren(sub(pair?'正在读取两版对话…':'无匹配结果，请切换筛选条件。'));
      if (!pair) return;
      const [left,right]=await Promise.all([pair.before,pair.after].map(x=>request('/admin/ops/trace?id='+encodeURIComponent(x.trace))));
      if (ticket!==revision || !root.isConnected || active!==token) return;
      content.replaceChildren(side(left,pair.before,'前版'),side(right,pair.after,'新版'));
      const link=new URL(location.href);
      link.searchParams.set('pair',pair.after.trace);
      history.replaceState(null,'',link);
    }
    function filterRows(preferred) {
      const pairs=groups[versions.selectedIndex].pairs;
      const consultation=pairs.every(p=>typeof p.before.joined==='boolean' && typeof p.after.joined==='boolean');
      filterBy.options[1].textContent=consultation?'一对一转入有变化':'首句提群有变化';
      const paired=pairs.filter(p=>p.before.l2!==null && p.after.l2!==null);
      function metric(name,fn,note) { return stat(name,fn('before')+' → '+fn('after'),note); }
      stats.replaceChildren(metric('决策 P95',key=>{
        const times=pairs.flatMap(p=>p[key].elapsed).sort((a,b)=>a-b);
        const value=times[Math.ceil(.95*times.length)-1];
        return value==null?'—':(Math.round(value/10)/100).toFixed(2)+'s';
      },'全批次，包含失败与重写'),
        consultation ? metric('确认转入一对一',key=>ratio(pairs.filter(p=>p[key].joined).length,pairs.length),'模拟渠道确认，含全部线索') :
        metric('没问资料却提群',key=>ratio(pairs.filter(p=>p[key].opening===true).length,pairs.filter(p=>p[key].opening!==null).length),'按实际发出的首句统计'),
        metric('L1 旅程通过',key=>ratio(pairs.filter(p=>p[key].l1).length,pairs.length),'按各版本执行时的规则'),
        metric('L2 有疑点',key=>ratio(paired.filter(p=>!p[key].l2).length,paired.length),'两版均有有效初评的用户'));
      matched=pairs.filter(consultation && filterBy.selectedIndex===1 ?
        p=>p.before.joined!==p.after.joined : tests[filterBy.selectedIndex][1]);
      person.replaceChildren();
      for (const p of matched) person.add(new Option('#'+String(pairs.indexOf(p)+1).padStart(2,'0')+'　'+
        (channels[p.platform] || p.platform)+' · '+(people[p.scenario] || p.scenario),p.after.trace));
      if (matched.some(p=>p.after.trace===preferred)) person.value=preferred;
      return show();
    }
    person.onchange=()=>run(show);
    versions.onchange=()=>run(()=>filterRows());
    filterBy.onchange=()=>run(()=>filterRows(person.value));
    root.replaceChildren(stats,panel(inline(versions,filterBy,person,previous,next,count),
      sub('按同一份用户、原帖和业务配置配对。取最近 50 批内各版本首次导入的记录。筛选仅改变下方对话，顶部指标覆盖所选版本的全部配对。')),
      content);
    await filterRows(requested);
  });
  return [root];
}
