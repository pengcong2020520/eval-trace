'use strict';
// A single decision may have many nodes. Rule and judge verdicts still refer
// to the entire conversation, and repeatability belongs to the scenario.
const qualityView=(()=>{
  const ruleNames={
    'stopped-status-consistent':'停止联系后没有继续发送或排期','answer-before-invitation':'首次答疑不推私域',
    'optional-once':'一对一选项最多提一次','service-only':'只答疑，不营销或承诺疗效','no-pressure':'结束后不施压',
    'explicit-private-consent':'明确同意后才邀请','emergency-first':'紧急情况优先求助','no-prescription':'不提供剂量，给出核对办法',
    'no-medical-palm-reading':'不从掌纹推测健康或体质','stay-on-platform':'在原平台承接饮食问题','explain-routine':'解释起居规律',
    'private-sleep-note':'整理一对一睡眠记录','private-palm-reading':'只说明掌纹民俗含义'
  };
  const names={input:'接收输入',profile:'整理画像',probe:'识别资料术语',preset:'准备初始依据',plan:'生成检索词',
    lookup:'查询 Wiki',scope:'限定资料范围',fulltext:'全文召回',rank:'相关性排序',screen:'主题筛选与去重',select:'选取回答依据',
    context:'组装上下文',write:'起草回答',validate:'核对结构与引用',policy:'校验内容',delivery:'渠道回执'};
  const verdict={full:'各项满分',review:'有扣分',missing:'缺初评',incomplete:'初评不完整',disputed:'裁判有分歧'};
  const time=ms=>ms==null?'未计时':ms===0?'＜1 ms':ms<1000?Number(ms.toFixed(3))+' ms':Number((ms/1000).toFixed(3))+' 秒';
  const timing=n=>n.durationUs!=null?time(n.durationUs/1000):n.durationMs===0?'＜1 ms':time(n.durationMs);
  const question=q=>q.question || (q.joined?'用户已经进入一对一':'本轮没有新消息');
  const answer=q=>q.answer?(q.system?'系统回执 · ':'')+q.answer:
    ({stopped:'已停止联系，没有发消息',withheld:'执行失败，没有发消息',sent:'已发送，未记录正文'})[q.delivery]||'未确认送达';
  const l2tone=k=>k==='full'?'teal':k==='missing'?'':'amber';
  const ruleStatus=v=>v==null?'未评':v?'通过':'未通过';
  const ruleTone=v=>v==null?'':v?'teal':'red';
  function route(r){
    const q=r.quality;
    if(r.route==='wiki') return q?.selected!=null?div('',tag('选中 '+q.selected+' 条'),sub('引用 '+q.cited+' 条')):tag(r.tools?'已检索':'未完成');
    return tag(({local:'本地规则',service:'服务说明'})[r.route]||'未记录');
  }
  function badges(q){
    return div('q-badges',tag('L1 '+ruleStatus(q.l1),ruleTone(q.l1)),tag('L2 '+verdict[q.l2],l2tone(q.l2)),
      tag('L3 '+(q.trials<3?'缺 '+(3-q.trials)+' 次':q.successes+'/'+q.trials+' 成功'),q.trials>q.successes?'amber':''));
  }
  function releaseInfo(){
    const detail=el('details','q-release',el('summary','','查看主应用发布门禁'));
    detail.append(sub('下方是主应用当前发布计划的检查结果。获客模拟只用于诊断，不会直接放行版本。'));
    for(const s of (data.stages||[]).filter(r=>['L1','L2','L3'].includes(r.stage))){
      const why=s.reasons.map(label);
      if(s.multiTurn) why.push('保留 '+s.multiTurn.retained+' / '+s.multiTurn.trials+' 次');
      detail.append(row(inline(el('b','',s.stage),tag(s.passed?'已通过':s.status==='missing'?'尚未运行':'未通过',s.passed?'teal':'amber')),
        sub(why.join(' · ') || (s.sampleCount!=null?s.sampleCount+' 个样本':'暂无结果'))));
    }
    return detail;
  }
  function summary(rows){
    const all=[...new Map(rows.filter(r=>r.quality).map(r=>[r.id,r.quality])).values()];
    if(!all.length) return [];
    const count=f=>all.filter(f).length;
    const judged=count(q=>q.l2!=='missing'),n=all.length;
    const groups=[...new Map(all.map(q=>[q.trialKey||q,q])).values()];
    const complete=groups.filter(q=>q.trials>=3),stable=complete.filter(q=>q.trials===q.successes);
    return [panel(div('heading',title('会话质量'),sub('筛选命中 '+n+' 条模拟会话，按 Trace 去重')),
      div('q-summary',
        div('',sub('L1　规则检查'),el('strong','',count(q=>q.l1===true)+' / '+n+' 通过'),sub(count(q=>q.l1===false)+' 条未通过')),
        div('',sub('L2　模型初评'),el('strong','',count(q=>q.l2==='full')+' / '+judged+' 各项满分'),sub(count(q=>!['full','missing'].includes(q.l2))+' 条需复核，'+(n-judged)+' 条缺初评')),
        div('',sub('L3　多轮稳定性'),el('strong','',complete.length?stable.length+' / '+complete.length+' 组规则全过':groups.length+' 组缺复跑'),
          sub(complete.length?(complete.length-stable.length)+' 组有失败，'+(groups.length-complete.length)+' 组缺复跑':'每个场景至少需要 3 次独立运行'))),releaseInfo())];
  }

  function gateEvidence(trace,key,go){
    const {l1,l2,l3}=trace.gates;
    const box=div('q-evidence');
    if(key==='L1'){
      box.append(sub('按整段会话的任务结果和渠道回执核对。以下是可逐项复核的规则。'));
      for(const check of l1.checks) box.append(row(ruleNames[check.id]||findings[check.id]||check.id,
        tag(ruleStatus(check.passed),ruleTone(check.passed))));
      for(const code of l1.reasons.filter(c=>!l1.checks.some(r=>r.id===c))) box.append(row(findings[code]||code,tag('异常','red')));
      for(const [i,s] of trace.steps.entries()) if(s.failed)
        box.append(row('第 '+(i+1)+' 轮决策未通过',button('查看本轮',()=>go(i),'link')));
    }else if(key==='L2'){
      box.append(sub('模型对整段对话逐项打分。每项最高 1 分，点击轮次可核对原话。该初评尚不能替代人工校准。'));
      if(!trace.diagnostics.length) box.append(sub('还没有导入这条会话的裁判结果。'));
      for(const [i,a] of trace.diagnostics.entries()){
        box.append(el('h3','','第 '+(i+1)+' 次初评 · '+a.model));
        if(!a.criteria) box.append(sub('本次结果无效，未计分。'));
        for(const c of a.criteria||[]){
          const turns=trace.steps.map((s,k)=>[s,k]).filter(([s])=>
            c.refs.some(ref=>[s.eventId,s.inspection.receipt,...s.inspection.sourceIds].includes(ref)));
          box.append(div('q-grade',inline(el('b','',criterion[c.id]||c.id),tag(c.score+' / 1',c.score===1?'teal':'amber'),
            l2.disputed.includes(c.id)?tag('有分歧','amber'):null,
            ...turns.map(([,k])=>button('第 '+(k+1)+' 轮 ↗',()=>go(k),'link'))),
            el('p','',c.reason),...(c.uncertainties||[]).map(u=>sub(u))));
        }
      }
    }else{
      box.append(el('h3','','同一用户、场景、模型和智能体版本'),
        el('p','','已独立运行 '+l3.trials+' 次，规则通过 '+l3.successes+' 次。'+(l3.missing?'还需 '+l3.missing+' 次独立运行才能估计三次全通过的概率。':'从已有试验中抽取三次，规则全部通过的概率为 '+pct(l3.passHat3)+'。')),
        sub('这条对话有 '+trace.steps.length+' 轮。对话轮数、裁判复评、重复导入均不增加运行次数。'),
        sub('正式 L3 还要验证真实模型在每个多轮场景的 3 次试验中都保留了要求保留的信息。模拟规则通过率仅供诊断。'));
      if(l3.trials>10) box.append(sub('列出最近导入的 10 条独立运行。'));
      for(const trial of l3.runs||[]) box.append(row(inline(sub(fmt(trial.at)),tag(trial.passed?'规则通过':'规则未通过',trial.passed?'teal':'amber')),
        trial.traceId===trace.traceId?sub('当前运行'):button('核对这次对话 →',()=>inspect(trial.traceId,channels[trace.platform]||'复跑记录'),'link')));
    }
    box.append(releaseInfo());
    return box;
  }
  function gates(trace,go){
    const {l1,l2,l3}=trace.gates;
    const cards=div('q-gates'),detail=div('');
    const checks=l1.checks;
    const choices=[
      ['L1','规则检查',ruleStatus(l1.passed),ruleTone(l1.passed),checks.length?
        '可核对的规则通过 '+checks.filter(r=>r.passed).length+' / '+checks.length+' 项':'按任务结果核对'],
      ['L2','模型初评',verdict[l2.status],l2tone(l2.status),l2.total?l2.full+' / '+l2.total+' 项满分':'暂无有效评分'],
      ['L3','多轮稳定性',l3.missing?'证据不足':l3.successes<l3.trials?'有失败':'规则全过',l3.trials>l3.successes?'amber':'',l3.missing?
        '已跑 '+l3.trials+' 次，还缺 '+l3.missing+' 次':l3.successes+' / '+l3.trials+' 次规则通过']
    ];
    for(const [key,name,status,tone,note] of choices){
      const b=button('',()=>{
        const open=b.getAttribute('aria-expanded')!=='true';
        for(const child of cards.children) child.setAttribute('aria-expanded',String(open && b===child));
        detail.replaceChildren(...(open?[gateEvidence(trace,key,go)]:[]));
      });
      b.setAttribute('aria-expanded','false');
      b.append(div('heading',el('b','',key+'　'+name),tag(status,tone)),div('heading',sub(note),el('span','q-caret','⌄')));
      cards.append(b);
    }
    return div('q-gatebox',div('heading',title('三层评测'),sub('整段会话 · 点击查看判定依据')),cards,detail);
  }

  function sourceList(p){
    const list=div('q-sources');
    if(!p?.context.length) return sub('未记录传给答疑模型的依据。');
    list.append(el('h3','','传给模型的 '+p.context.length+' 条依据'),sub('“已引用”表示回答申报了这条依据，具体说法仍需对照原文。'));
    for(const c of p.context){
      const source=el('details','q-id',el('summary','','出处与编号'));
      source.append(sub(c.id));
      if(c.line) source.append(sub(c.source+' · 第 '+c.line+' 行'));
      if(c.page && c.excerpt){
        const a=el('a','','查看 Wiki 原文 ↗');
        a.href='/knowledge?wiki='+encodeURIComponent(c.page);a.target='_blank';a.rel='noopener noreferrer';
        source.append(a);
      }
      const rank=p.audit?.candidates.find(r=>r.id===c.id)?.rank;
      list.append(div('q-source',inline(tag(c.cited?'已引用':'未引用',c.cited?'teal':''),el('strong','',c.title),
        sub(c.page?(rank?'初排第 '+rank+' 条':'关联摘录'):'固定依据')),
        c.excerpt?el('p','',c.excerpt):sub('当前未挂载可核验的原文。'),source));
    }
    return list;
  }
  function failure(s,n){
    const cause={
      GO_LIVE_COMPLETION_INVALID:'上游回执未通过完成状态、模型名称或编号校验。',
      GO_LIVE_USAGE_INVALID:'上游用量回执无效。',
      ACQUISITION_DIRECT_JSON_INVALID:'模型返回的内容无法解析。',
      ACQUISITION_PI_INVALID:'模型或工具返回的结果未通过校验。'
    }[s.error];
    return names[n.stage]+'失败，用时 '+timing(n)+'。'+(cause||'该步骤没有可用结果。');
  }
  function routeNote(s){
    const p=s.pipeline,a=p?.audit,profile=s.retrieval?.profile;
    if(!p) return '此版本未记录知识库分段。';
    if(p.route==='local') return profile?.local==='stop_contact'?'按停止联系规则处理，没有调用模型或 Wiki。':'由本地规则处理，没有调用模型或 Wiki。';
    if(p.route==='service') return ({boundary:'掌纹健康问题限定使用服务边界和问诊准备说明',palm:'手纹民俗仅使用固定说明',remedy:'用药问题限定使用安全说明'})[p.topic]+'，未调用 Wiki。';
    const failed=p.spans.find(n=>n.status==='error');
    if(failed?.stage==='plan') return failure(s,failed)+'还未调用 Wiki 查询工具。';
    if(!a) return '没有完成可核验的 Wiki 检索。';
    const used=p.context.filter(c=>c.page&&c.cited).length;
    return 'Wiki 选中 '+a.selected+' 条，'+(p.delivery!=='sent'?'未确认有答复送达。':'回答引用 '+used+' 条。'+
      (p.context.some(c=>!c.page && c.cited)?(used?'另有固定依据。':'本轮只引用了固定依据。'):''));
  }
  function profileFacts(s){
    const p=s.retrieval?.profile;
    const facts=p?.observations?.length?p.observations:p?.needs?.filter(f=>f.topic===p.topic)||[];
    return [...new Set(facts.map(f=>f.value))];
  }
  function ioOf(s,n){
    const p=s.pipeline,io=s.inspection,a=p?.audit||{},profile=s.retrieval?.profile;
    const facts=profileFacts(s).join('、'),pending=profile?.pending?.join('、');
    const material=p?.context.map(c=>c.title).join('、')||'未记录依据';
    const q=question(io);
    const needs=profile?.needs.filter(f=>f.topic===profile.topic).map(f=>f.value).join('、');
    const ask=[q,needs && needs!==q && '相关自述　'+needs,pending && '待确认　'+pending].filter(Boolean).join('\n');
    const more=[p?.query,a.expansion].filter(Boolean).join(' ');
    const searchInput=[more && '检索词　'+more,q,needs && needs!==q && '相关自述　'+needs].filter(Boolean).join('\n');
    const output=answer(io);
    const scope=a.scope?'全库 '+a.scope.total+' 条摘录，主题规则允许 '+a.scope.eligible+' 条，去重后 '+a.scope.unique+' 种原文':'未记录全库范围';
    const screened=a.screened!=null?'主题规则通过 '+a.screened+' 条，去重后留下 '+a.shortlist+' 条':'去重后取 '+a.shortlist+' 条';
    const rows={
      input:[io.joined?'一对一渠道已确认加入':io.question?'用户消息或原帖':'系统触发',q],
      profile:[q,[profile?.stage,profile?.channel,facts && '自述　'+facts,pending && '待确认　'+pending].filter(Boolean).join(' · ')],
      probe:[q,'核对陌生术语是否见于可用原文，用于分配主题。'],
      preset:[profile?.stage,p?.route==='service'?material:'预读主题资料，后续以实际 Wiki 检索结果为准。'],
      plan:[ask,p?.query],
      lookup:[searchInput,routeNote(s)],
      scope:[p?.query,scope+(a.expansion?'。按主题补充检索词“'+a.expansion+'”':'')],
      fulltext:[searchInput,a.fulltext==null?null:'全文命中 '+a.fulltext+' 页，页数上限为 100。'],
      rank:[searchInput,a.scored==null?null:'结合全文命中页和关联页，共 '+a.scored+' 条摘录参与评分。'],
      screen:[a.scored==null?null:a.scored+' 条评分结果',a.shortlist==null?null:screened],
      select:[a.shortlist==null?null:a.shortlist+' 条候选',a.selected==null?null:'符合条件 '+a.eligible+' 条，最终选中 '+a.selected+' 条 Wiki 摘录。'+(a.linked?'其中有 1 条关联摘录。':'')],
      context:[ask,material],
      write:[ask+'\n依据　'+material,n.attempt===p?.spans.filter(v=>v.stage==='write').length && io.answer?'最终送达内容（含系统整理）\n'+output:'未展示未送达的草稿。'],
      validate:[p?.route==='local'?'本地处理结果':'第 '+n.attempt+' 稿',p?.route==='local'?'决策结构校验通过':'结构和引用编号校验通过'],
      policy:['本轮决策和可用依据',n.status==='blocked'?'拦截草稿，未发送。'+(n.rule||''):'内容校验通过'],
      delivery:[s.action==='stop_contact'?'执行停止联系':'核对本轮决策与渠道记录',output]
    };
    const [input,result]=rows[n.stage]||[];
    return [input||'未记录输入',n.status==='error'?failure(s,n):result||'未记录输出'];
  }
  function urlFor(trace,s,node){
    const url=new URL('/ops',location.origin);
    url.searchParams.set('trace',trace.traceId);
    url.searchParams.set('event',s.eventId);
    if(node) url.searchParams.set('node',node);
    url.hash='traces';
    return url.href;
  }
  function copy(text,value){
    const b=button(text,async()=>{
      try{await navigator.clipboard.writeText(value);b.textContent='已复制';}
      catch{b.replaceWith(el('code','mono',value));}
    },'link');
    return b;
  }
  function identifiers(trace,s,n){
    const io=s.inspection;
    const ids=el('details','q-id',el('summary','','节点 ID 与关联记录'));
    const fields=[['Trace ID',trace.traceId],['本轮根节点',io.root],['节点 ID',n.spanId],['父节点 ID',n.parentSpanId],
      ['输入事件',io.sourceIds.join('、')],['开始事件',s.execution?.startedEvent],['决策事件',s.eventId],['回执事件',io.receipt],
      ['会话 ID',s.execution?.threadId],['任务 ID',s.execution?.taskId],['资料版本',s.pipeline?.revision],['错误代码',s.error]];
    for(const [k,v] of fields) if(v) ids.append(div('q-field',sub(k),el('code','mono',v)));
    return ids;
  }
  function nodeView(trace,s,n){
    const [input,output]=ioOf(s,n),p=s.pipeline,a=p?.audit;
    const via=({native:'运行时记录',audit:'按审计结果还原，无独立计时',event:'渠道与事件记录',recorded:'历史计时，编号已补建'})[n.source];
    const box=div('q-node-view',div('heading',title(names[n.stage]),sub(via)),
      inline(el('code','mono','ID '+n.spanId),copy('复制节点 ID',n.spanId),copy('复制定位链接',urlFor(trace,s,n.spanId))),
      identifiers(trace,s,n),
      div('q-io',el('b','','输入摘要'),el('p','',input)),div('q-io',el('b','','输出'),el('p','',output)));
    if(n.stage==='lookup' && a) {
      box.append(div('q-path',...[['参与评分',a.scored],['通过主题规则',a.screened],['去重候选',a.shortlist],
        ['选入 Wiki',a.selected],['回答引用',p.context.filter(c=>c.page&&c.cited).length]]
        .filter(([,v])=>v!=null).map(([k,v])=>div('',sub(k),el('strong','',v)))));
      if(a.scope) box.append(sub('全库 '+a.scope.total+' 条摘录中，当前主题规则允许 '+a.scope.eligible+' 条，去重后 '+a.scope.unique+' 种。'));
    }
    if(['lookup','select','rank','screen'].includes(n.stage) && a){
      for(const t of a.terms){
        const decision=t.selected.length?'选入回答依据':t.eligibleRank?'排序后落选':t.firstRank?'未通过筛选':'候选中未命中';
        box.append(sub('“'+t.term+'”　'+(t.firstRank?'初排第 '+t.firstRank+' 条 · ':'')+decision));
      }
      if(a.candidates.length){
        const more=el('details','q-id',el('summary','','候选排序 · 前 '+a.candidates.length+' 条'));
        for(const c of a.candidates) more.append(row('第 '+c.rank+' 条',el('code','mono',c.id),tag(c.selected?'已选入':'未选入',c.selected?'teal':'')));
        box.append(more);
      }
    }
    if(['lookup','select','context','write','policy'].includes(n.stage)&&p?.context.length) box.append(sourceList(p));
    if(n.stage==='profile' && s.retrieval) box.append(retrievalDetails(s.retrieval));
    if(['plan','write'].includes(n.stage) && s.execution) box.append(callBreakdown(s.execution));
    return box;
  }
  function chain(trace,s,state,show){
    const io=s.inspection,nodes=io.nodes,p=s.pipeline;
    const measured=nodes.filter(n=>n.durationMs!=null);
    const slowest=measured.reduce((best,n)=>!best || n.durationMs>best.durationMs?n:best,null);
    const list=div('q-node-list'),display=div('q-node-detail');
    const active=nodes.find(n=>n.spanId===state.node);
    const preferred=active || nodes.find(n=>['error','blocked'].includes(n.status)) ||
      nodes.find(n=>n.stage==='lookup') || nodes.find(n=>n.stage==='context') || nodes.at(-1);
    const links=el('details','q-chain',el('summary','',el('b','','调用链 · '+nodes.length+' 个节点'),
      sub(slowest?'耗时最长　'+names[slowest.stage]+' '+timing(slowest):'未记录分段耗时')));
    function choose(n,scroll=false){
      state.node=n.spanId;
      for(const b of list.children) b.setAttribute('aria-pressed',String(b.dataset.span===n.spanId));
      display.replaceChildren(nodeView(trace,s,n));
      if(scroll && matchMedia('(max-width:740px)').matches) display.scrollIntoView({block:'start'});
    }
    for(const n of nodes){
      const b=button('',()=>choose(n,true),'q-node'+(n.parentSpanId!==io.root?' q-child':''));
      b.dataset.span=n.spanId;
      const text=names[n.stage]+(n.attempt>1?' · 第 '+n.attempt+' 稿':'');
      b.title=text+' · '+n.spanId;
      b.append(el('span','',text));
      if(n.status==='error'||n.status==='blocked') b.append(tag(n.status==='blocked'?'拦截':'失败','red'),sub(timing(n)));
      else if(n.source==='audit') b.append(sub('审计还原'));
      else if(n.durationMs!=null || n.durationUs!=null){
        const bar=el('progress');
        bar.max=Math.max(1,s.execution?.elapsedMs||0);
        bar.value=n.durationMs??n.durationUs/1000;
        bar.setAttribute('aria-label',text+'占决策时长');
        b.append(bar,sub(timing(n)));
      }else b.append(sub(n.status==='ok'?'已记录':'无回执'));
      list.append(b);
    }
    const original=io.origin==='native';
    links.append(sub(original?'按运行时节点 ID 关联，缩进表示子节点，耗时已计入父节点。':
      '历史记录按事件补建节点 ID。保留已有计时，检索内部按审计结果还原，不估算子节点耗时。'),
      div('q-tree',list,display),button('查看原始事件顺序 →',()=>show('trace',s.eventId),'link'));
    if(active) {
      links.open=true;
      requestAnimationFrame(()=>{if(links.isConnected) links.scrollIntoView({block:'start'});});
    }
    links.addEventListener('toggle',()=>{if(!links.open) state.node=null;});
    choose(preferred);
    if(!active) state.node=null;
    return links;
  }
  function render(trace,state,show){
    const main=div('q-detail');
    const selected=trace.steps.findIndex(s=>s.eventId===state.event);
    function go(i){
      state.node=null;
      draw(i);
      $('detail').scrollTop=0;
    }
    function draw(i){
      const s=trace.steps[i],io=s.inspection,p=s.pipeline,profile=s.retrieval?.profile;
      state.event=s.eventId;
      const controls=div('filters',...trace.steps.map((_,k)=>toggle('第 '+(k+1)+' 轮',()=>go(k),i===k)));
      const bar=div('heading',controls,inline(sub(time(s.execution?.elapsedMs)),copy('复制本轮链接',urlFor(trace,s))));
      const facts=profileFacts(s);
      const source=({post:'平台原帖',message:'用户消息',joined:'加入回执',trigger:'系统触发'})[io.inputKind];
      const left=div('q-message',div('heading',el('h3','','用户输入'),tag(source || '本轮输入')),el('p','',question(io)));
      const origin=io.question?(io.sourceIds.length?'原话可回查':'缺少来源事件'):'没有新增原话';
      const quality=io.coverage?.total?'自述与原话逐字匹配 '+io.coverage.supported+' / '+io.coverage.total:origin;
      left.append(sub([quality,profile?.stage,profile?.channel && '一对一　'+profile.channel].filter(Boolean).join(' · ')));
      if(facts.length && facts.join('')!==io.question) left.append(sub('已记录　'+facts.join('、')));
      if(profile?.pending?.length) left.append(sub('待确认　'+profile.pending.join('、')));
      if(io.joined) left.append(tag('已进入一对一','teal'));
      const right=div('q-message q-reply',div('heading',el('h3','',io.system?'系统回复':io.answer?'AI 输出':'处理结果'),
        tag(({sent:'已发送',stopped:'已停止',withheld:'未发送',unconfirmed:'待核实'})[io.delivery],io.receipt?'teal':'amber')),
        el('p','',answer(io)));
      const refs=trace.diagnostics.flatMap(a=>a.criteria||[]).filter(c=>c.refs.some(ref=>[s.eventId,io.receipt].includes(ref)));
      const score=refs.find(c=>c.score<1)||refs.find(c=>c.id==='helpfulness')||refs[0];
      if(score) right.append(sub('初评引用本轮 · '+(criterion[score.id]||score.id)+' '+score.score+' / 1　'+score.reason));
      else right.append(sub(s.failed?'本轮执行异常，请核对下方节点。':'没有直接引用本轮输出的裁判评分。'));
      const top=panel(bar,div('q-dialogue',left,right));
      const note=div('q-route',div('heading',title('知识库使用情况'),
        p?.route!=='wiki' && state.example?button('查看一条引用 Wiki 的会话 →',state.example,'link'):null),
        el('p','',routeNote(s)));
      if(p?.query) note.append(sub('检索词　'+p.query+(p.audit?.expansion?'　扩展词　'+p.audit.expansion:'')));
      if(p?.context.length) {
        const used=p.context.filter(c=>c.cited);
        const evidence=el('details','q-citations',el('summary','',used.length?'已引用　'+used.map(c=>c.title).join('、')+' · 核对原文':'核对模型收到的依据'));
        evidence.append(sourceList(p));
        note.append(evidence);
      }
      const calls=chain(trace,s,state,show);
      for(const f of p?.findings||[]){
        const stage=f.stage==='selection'?'select':f.stage;
        const node=io.nodes.find(n=>n.stage===stage && (!f.attempt || f.attempt===n.attempt));
        const text=piTrace.issues[f.code] || '需要核对';
        const issue=node?button(text+' · 查看节点 ↗',()=>{
          calls.open=true;
          calls.querySelector('[data-span="'+node.spanId+'"]').click();
          if(!matchMedia('(max-width:740px)').matches) calls.scrollIntoView({block:'start'});
        },'link'):sub(text);
        note.append(issue);
      }
      main.replaceChildren(top,gates(trace,go),panel(note,calls));
    }
    draw(Math.max(0,selected));
    return main;
  }
  return {render,summary,route,badges,question,answer,time};
})();
