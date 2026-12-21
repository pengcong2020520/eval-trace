'use strict';
// Same recorded steps in the administrator's live rehearsal and in Ops.
const piTrace=(()=>{
  const names={profile:'读取画像',plan:'生成检索词',lookup:'查询 Wiki',context:'组装回答依据',write:'生成回答',
    validate:'核对结构和引用编号',policy:'校验内容和引文',selection:'筛选与排序',unknown:'未完整记录',
    probe:'识别资料术语',preset:'准备初始依据',scope:'限定资料范围',fulltext:'全文召回',rank:'相关性排序',screen:'主题筛选与去重',select:'选取回答依据'};
  const issues={rank_cutoff:'命中后未入选',focus_filtered:'含关键词的摘录未通过筛选',focus_not_recalled:'候选内没有直接命中',
    no_matches:'未召回摘录',all_filtered:'全部候选被过滤',anchors_only:'仅保留固定依据',wiki_uncited:'收到动态摘录但未引用',
    insufficient_evidence:'缺少可核验的解释',draft_blocked:'草稿被拦截',stage_error:'阶段执行失败',
    unrecorded_rejection:'最终拦截规则未记录',unrecorded_error:'未记录失败阶段'};
  const destinations={sent:'渠道已发送',responded:'返回试聊页面',stopped:'停止触达',withheld:'未发送',unconfirmed:'没有发送回执'};
  function node(tag,text,cls=''){
    const el=document.createElement(tag);el.className=cls;
    if(text!=null) el.textContent=text;
    return el;
  }
  function describe(f) {
    return [names[f.stage],issues[f.code],f.attempt?'第 '+f.attempt+' 稿':'',f.rule,
      f.term?'“'+f.term+'”':'',f.rank?'初排第 '+f.rank+' 条':''].filter(Boolean).join(' · ');
  }
  function render(t,open=false){
    const box=node('details',null,'pi-trace');
    box.open=open;
    const label={wiki:'Pi 检索与答疑',service:'服务说明与答疑',local:'本地规则'}[t.route];
    box.append(node('summary',label+' · '+(destinations[t.delivery]||'无回执')+(t.receipt?' · '+t.receipt:'')));
    if(t.tree){
      const ids=node('details');
      ids.append(node('summary','查看节点编号与子步骤'),node('small','Trace ID '+t.tree.traceId),node('small','本轮根节点 '+t.tree.root));
      for(const n of t.tree.nodes){
        ids.append(node('small',names[n.stage]+' · '+n.spanId));
        for(const c of n.children) ids.append(node('small','　↳ '+names[c.stage]+' · '+c.durationUs/1000+' ms · '+c.spanId));
      }
      box.append(ids);
    }else if(t.id)box.append(node('small','本轮编号 '+t.id));
    if(t.source==='replayed')box.append(node('p','历史回放 · 使用原检索词和同一版本资料库重算，未补造分段计时。'));
    box.append(node('p','相关自述 '+t.facts+' 条，来自上次会话 '+t.recalled+' 条。'));
    if(t.route!=='wiki')box.append(node('small',t.route==='local'?'按规则处理，未请求模型。':
      t.topic==='boundary'?'掌纹不能作为健康判断的依据。跳过检索词生成，使用问诊准备说明。':'使用固定服务边界，无需查典籍。'));
    if(t.query)box.append(node('p','检索词　'+t.query),node('small','Wiki '+t.revision.slice(0,12)));
    for(const issue of t.findings)box.append(node('p',describe(issue),'pi-issue'));
    if(t.spans.length){
      const waterfall=node('ol',null,'pi-waterfall');
      const max=Math.max(1,...t.spans.map(s=>s.offsetMs+s.durationMs));
      for(const s of t.spans){
        const line=node('li',null,s.status==='ok'?'':'pi-warn');
        const bar=node('progress');bar.max=max;bar.value=s.durationMs;
        bar.setAttribute('aria-label',names[s.stage]+'耗时');
        line.append(node('span',names[s.stage]),bar,node('span',s.durationMs+' ms'));
        line.title='开始偏移 +'+s.offsetMs+' ms';
        if(s.status!=='ok')line.append(node('small',s.rule||'执行失败'));
        waterfall.append(line);
      }
      box.append(waterfall);
    }
    const a=t.audit;
    if(a){
      box.append(node('strong','从召回到引用'));
      if(a.scope)box.append(node('p','全库 '+a.scope.total+' 条摘录中，本主题规则允许 '+a.scope.eligible+' 条，共 '+a.scope.unique+' 种不同原文。'));
      if(a.expansion)box.append(node('small','按画像主题补充检索词　'+a.expansion));
      const screened=a.screened!=null?'通过主题规则 '+a.screened+' 条 → 去重后保留 '+a.shortlist:
        '去重后取前 '+a.shortlist+' 条 → 通过筛选 '+a.eligible;
      box.append(node('p','参与评分 '+(a.scored||0)+' 条 → '+screened+' 条 → 选用 Wiki '+a.selected+' 条 → 实际引用 '+t.context.filter(e=>e.page&&e.cited).length+' 条'),
        node('small','过滤 '+(a.filtered+(a.screened!=null?a.scored-a.screened:0))+' 条，额外去重 '+a.deduplicated+' 条。全文页命中 '+(a.fulltext||0)+' 页。'+(a.linked?'含 1 条关联摘录。':'')));
      for(const term of a.terms){
        const rank=term.firstRank?'初排第 '+term.firstRank+' 条':'前列候选未直接命中';
        const used=t.context.some(e=>term.selected.includes(e.id)&&e.cited);
        const decision=used?'已引用':term.selected.length?'已选入':term.eligibleRank?'排序后落选':term.firstRank?'未通过筛选':'';
        box.append(node('p',['“'+term.term+'”',rank,decision].filter(Boolean).join(' · ')));
      }
    }
    if(t.context.length)box.append(node('strong','传给答疑模型的依据'));
    for(const c of t.context){
      const rank=a?.candidates.find(r=>r.id===c.id)?.rank;
      const item=node('div',null,'pi-source');
      item.append(node('span',(c.cited?'已引用':'未引用')+' · '+c.title+(rank?' · 初排第 '+rank:'')+(a?.linked===c.id?' · 关联摘录':'')));
      if(c.line)item.append(node('small',c.source+' · 第 '+c.line+' 行'));
      if(c.page){
        const link=node('a','查看 Wiki 原文 ↗');
        link.href='/knowledge?wiki='+encodeURIComponent(c.page);link.target='_blank';link.rel='noopener noreferrer';
        item.append(link);
      }
      box.append(item);
    }
    if(t.route!=='local')box.append(node('small','引用表示模型选择了这条依据。请结合原文核实具体说法。'));
    return box;
  }
  return {render,describe,issues};
})();
