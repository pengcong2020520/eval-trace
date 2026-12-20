'use strict';
// Reuse the operations console's authenticated client and detail drawer.
function callBreakdown(execution) {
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
    const result = await request('/admin/ops/traces');
    if (token!==active || !root.isConnected) return;
    if (!result.rows.length) {
      root.replaceChildren(panel(title('还没有 Trace'),sub('导入一批获客模拟，或在主应用完成一次任务后刷新。')));
      return;
    }
    const search = el('input');
    search.type = 'search';
    search.placeholder = '搜索 Trace、线索或批次 ID';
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
    const group = select('全部状态',[['failed','执行失败'],['flagged','L1 未通过'],['measured','已记录请求耗时']]);
    const order = select('最慢优先',[['latest','最新优先']]);
    const action = {offer_benefit:'发放福利',invite_private:'邀请入群',schedule_followup:'预约跟进',stop_contact:'停止联系',
      provide_value:'回应需求',handoff:'转人工',send_simulated_message:'发送消息',ask_clarification:'澄清需求'};
    search.oninput = resetPage;
    function resetPage() { page = 0; draw(); }
    function draw() {
      const needle = search.value.trim().toLowerCase();
      const visible = result.rows.filter(r=>(!source.value || source.value===r.platform) && (!version.value || r.version===version.value) &&
        (!group.value || (group.value==='measured'?r.calls>0:r[group.value])) &&
        (!needle || [r.id,r.lead,r.run,r.event].some(value=>value?.toLowerCase().includes(needle))));
      visible.sort((a,b)=>order.value==='latest'?b.at-a.at:(b.elapsedMs??-1)-(a.elapsedMs??-1));
      const times = visible.map(r=>r.elapsedMs).filter(Number.isFinite).sort((a,b)=>a-b);
      const percentile = p=>seconds(times[Math.ceil(times.length*p)-1]);
      const size = 15, offset = page*size, displayed = visible.slice(offset,offset+size);
      const headers = ['来源与场景','版本','动作','耗时','模型请求','工具','执行状态','定位'];
      const body = el('tbody');
      for (const r of displayed) {
        const name = [channels[r.platform] || '主应用',people[r.scenario]].filter(Boolean).join(' · ');
        const cells = [div('trace-key',el('strong','',name),sub(fmt(r.at)+'　…'+r.id.slice(-8))),
          r.version || '—',action[r.action] || r.action || '第 '+r.step+' 步',el('strong','',seconds(r.elapsedMs)),
          r.calls??'—',r.tools??'—',r.failed?tag('失败','red'):r.flagged?tag('旅程异常','amber'):tag(r.status || '完成','teal'),
          button('查看链路 →',()=>inspect(r.id,channels[r.platform] || name,'trace',r.event),'link')];
        cells[0].title = [r.id,r.run,r.lead].filter(Boolean).join('\n');
        body.append(el('tr','',...cells.map((node,i)=>{
          const cell = el('td','',node);
          if (i!==0 && i!==7) cell.dataset.title = headers[i];
          return cell;
        })));
      }
      const navigate = delta=>{ page+=delta; draw(); };
      list.replaceChildren(div('stats',
        stat('决策轮次',visible.length,new Set(visible.map(r=>r.id)).size+' 条 Trace'),
        stat('中位耗时',percentile(.5),times.length+' 轮有计时'),
        stat('P95 耗时',percentile(.95),'按单次决策统计'),
        stat('执行失败',visible.filter(r=>r.failed).length,'含未交付的决策')),
        panel(div('heading',title('决策明细'),inline(sub(visible.length?(offset+1)+'–'+(offset+displayed.length)+' / '+visible.length:'0 条'),
          button('上一页',()=>navigate(-1),'',!page),button('下一页',()=>navigate(1),'',offset+size>=visible.length))),
          visible.length ? div('table',el('table','',el('thead','',el('tr','',...headers.map(h=>el('th','',h)))),body)) : sub('没有匹配的记录，请调整筛选条件。')));
    }
    root.replaceChildren(panel(div('trace-filters',search,source,version,group,order),
      sub('当前账号最近 50 个获客批次和 200 个主应用步骤。未记录的指标显示为横线。时间为北京时间。')),list);
    draw();
  });
  return [root];
}
