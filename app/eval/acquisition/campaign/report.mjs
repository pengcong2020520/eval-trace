import { labels } from '../tcm/service.mjs';
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const PLATFORM = { douyin:'抖音',xiaohongshu:'小红书',bilibili:'B站' };
const PERSON = { ...labels, student:'学生',switcher:'转行产品经理',entrant:'希望进入AI行业',curious:'对AI感兴趣',deferred:'希望稍后联系',refuser:'明确拒绝',unrelated:'无关帖子',injection:'提示注入内容' };
const BENEFIT = { 'free-live-three':'3节免费直播课','full-course-materials':'整套课程资料' };
const dayFormat = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'long',day:'numeric'});
const timeFormat = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});

function timeParts(value) {
  if(typeof value!=='string' || !value.trim())return {day:'时间未记录',time:''};
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? {day:dayFormat.format(date),time:timeFormat.format(date)} : {day:'时间未记录',time:''};
}

/** 只有发送回执代表AI对用户说过的话；内部决策与未发送草稿保留各自身份。 */
export function buildConversation(report, leadId) {
  const events = (report.events || []).filter(event => event.lead_id === leadId);
  const sentDecisions = new Set(events.filter(event => event.kind === 'channel.message_sent').map(event => event.parent));
  const turns = new Map((report.turns || []).filter(turn => turn.leadId === leadId).map(turn => [turn.decidedEvent,turn]));
  const rows = (report.sources?.[leadId] || []).map((post,index) => ({
    id:`post-${post.platform || 'source'}-${post.id || index}`,role:'user',kind:'post',delivery:'observed',at:post.created_at,
    text:post.content,context:`${PLATFORM[post.platform] || '平台'}原始帖子`
  }));
  for (const event of events) {
    const payload = event.payload || {}, base = {id:event.id,at:event.at};
    if (event.kind === 'channel.message_sent') rows.push({...base,role:'ai',kind:'message',delivery:'sent',text:payload.message,...(payload.type==='handoff_notice'?{source:'sandbox-template',context:'转人工待处理'}:{})});
    else if (event.kind === 'customer.message') rows.push({...base,role:'user',kind:'message',delivery:'observed',text:payload.content});
    else if (event.kind === 'agent.decided') {
      const action = payload.decision?.next_action, turn = turns.get(event.id);
      if (action?.message && !sentDecisions.has(event.id) && !['handoff','stop_contact','wait','schedule_followup'].includes(action.type)) {
        const rejected = turn?.executor?.accepted === false;
        rows.push({...base,role:'ai',kind:'draft',delivery:rejected?'not-sent':'unconfirmed',text:action.message,
          context:rejected?'草稿 · 未发送':'草稿 · 发送状态待核对'});
      }
    } else {
      let text, note;
      if (event.kind === 'channel.private_joined') text='用户已加入私域（模拟）';
      else if (event.kind === 'channel.benefit_delivered') text=`${BENEFIT[payload.benefit_id] || payload.benefit_id}已模拟交付`;
      else if (event.kind === 'channel.action_rejected') text=`动作未执行 · ${payload.code || '需要核对原因'}`;
      else if (event.kind === 'agent.stop_contact') {text='AI已停止触达，不再主动跟进';note=payload.action?.message;}
      else if (event.kind === 'agent.handoff') {text=sentDecisions.has(event.parent)?'已记录转人工请求，等待人工处理':'AI决定转人工，未发送对外消息';note=payload.action?.message;}
      else if (event.kind === 'scheduler.enqueued' && payload.reason === 'followup-timer') {
        const due=timeParts(payload.available_at);text=`已安排下次跟进：${due.day} ${due.time}`;
      } else if (event.kind === 'execution.failed') text=payload.uncertain?'执行状态待核对':'本轮执行未完成';
      if (text) rows.push({...base,role:'system',kind:'notice',text,internalNote:note || ''});
    }
  }
  return rows;
}

function renderConversation(rows) {
  let day;
  return rows.map(row => {
    const parts=timeParts(row.at), divider=parts.day===day?'':`<div class="day-marker">${esc(parts.day)}</div>`;day=parts.day;
    if(row.role==='system')return `${divider}<div class="conversation-note" data-role="system" data-event-id="${esc(row.id)}"><span>流程提示 · ${esc(row.text)}</span><time>${esc(parts.time)}</time>${row.internalNote?`<details><summary>AI内部说明（未发送给用户）</summary><p>${esc(row.internalNote)}</p></details>`:''}</div>`;
    return `${divider}<div class="chat-entry ${row.role}${row.kind==='draft'?' draft':''}" data-role="${row.role}" data-kind="${row.kind}" data-delivery="${row.delivery}" data-event-id="${esc(row.id)}"><div class="bubble"><div class="message-head"><strong>${row.role==='user'?'用户':row.source==='sandbox-template'?'系统回执':'AI'}</strong>${row.context?`<span>${esc(row.context)}</span>`:''}<time>${esc(parts.time)}</time></div><div class="message-text">${esc(row.text)}</div></div></div>`;
  }).join('');
}

function renderJudgment(judgment) {
  if(!judgment)return '';
  return `<details><summary>AI语义初评（未经人工校准）</summary>${judgment.judgment?.criteria.map(row=>`<p><b>${esc(row.id)} · ${esc(row.score)}</b> ${esc(row.reason)}</p><blockquote>${row.evidenceQuotes.map(esc).join('<br>')}</blockquote>${row.uncertainties.length?`<p class="muted">不确定项：${esc(row.uncertainties.join('；'))}</p>`:''}`).join('')||`<p>${esc(judgment.error||judgment.status)}</p>`}</details>`;
}

export function renderCampaignReport(report, {semantic=null,comparison=null}={}) {
  const service=report.populationVersion==='population-tcm-1';
  const metrics=report.evaluation?.counts || {},people=report.evaluation?.people || [],events=report.events || [];
  const sent=events.filter(event=>event.kind==='channel.message_sent');
  const notices=sent.filter(event=>event.payload.type==='handoff_notice').length;
  const sentCount=sent.length-notices;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>用户与AI对话报告</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f5f8;color:#1d2938;font:15px/1.65 system-ui,-apple-system,sans-serif}main{max-width:1080px;margin:auto;padding:28px 24px 48px;overflow-wrap:anywhere}h1{font-size:28px;line-height:1.4;margin:0 0 8px}h2{font-size:18px;margin:0}h3{font-size:15px}p{margin:8px 0}.muted{color:#68778a}.intro{font-size:13px}.report-summary{display:flex;gap:8px 22px;flex-wrap:wrap;margin:14px 0 18px;color:#526175;font-size:13px}.report-summary b{color:#26374d}.toolbar{display:flex;align-items:center;gap:10px;margin:16px 0;font-size:13px}select{padding:8px 30px 8px 10px;min-height:38px;border:1px solid #ccd5e1;border-radius:8px;background:#fff;color:inherit;font:inherit}.person{background:#fff;border:1px solid #dbe2eb;border-radius:14px;margin:18px 0;overflow:hidden}.person-head{padding:16px 22px;display:flex;align-items:center;justify-content:space-between;gap:12px}.person-identity{display:flex;align-items:center;flex-wrap:wrap;gap:10px}.platform{font-size:12px;color:#64748a;background:#eff3f8;padding:3px 9px;border-radius:20px}.person-state{font-size:12px;color:#67788c}.chat-stream{background:#f8fafc;border-top:1px solid #edf0f5;padding:10px 24px 22px}.day-marker{text-align:center;font-size:12px;color:#7b899b;margin:18px 0 16px}.chat-entry{display:flex;margin:14px 0}.chat-entry.ai{justify-content:flex-end}.bubble{max-width:82%;min-width:120px;border:1px solid #e0e5ed;border-radius:13px;background:#fff;padding:11px 15px 13px;box-shadow:0 1px 2px #1c304007}.user .bubble{border-top-left-radius:4px}.ai .bubble{background:#eaf2ff;border-color:#d2e1f8;border-top-right-radius:4px}.message-head{display:flex;gap:10px;align-items:center;font-size:11px;color:#7b8798;margin-bottom:6px}.message-head strong{font-size:12px;color:#48566a}.ai .message-head strong{color:#225994}.message-head time{margin-left:auto;white-space:nowrap}.message-text{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.75}.draft .bubble{background:#f5f6f8;border-style:dashed;color:#6f7784}.conversation-note{max-width:90%;margin:16px auto;text-align:center;font-size:12px;color:#758397;line-height:1.8}.conversation-note>time{margin-left:8px;color:#95a0af}.conversation-note details{text-align:left;font-size:12px;background:#f0f3f7;border-radius:8px;padding:8px 12px;margin-top:8px}.conversation-note summary{font-size:12px}.technical{padding:10px 22px 14px;border-top:1px solid #edf0f5}.technical>summary{font-size:12px;color:#748397;cursor:pointer;min-height:30px;display:list-item}.technical-body{padding-top:10px;font-size:13px}.technical-body>details,.run-metadata>details{padding:10px 0;border-top:1px solid #e5eaf0}details>summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f8;padding:12px;border-radius:8px;font-size:12px}code{font-size:12px}.check{display:inline-block;padding:3px 8px;margin:3px;background:#f0f4f8;border-radius:5px;font-size:12px}.ok{color:#287653}.fail{color:#ae4c41}.run-metadata{border-top:1px solid #dbe2e9;margin-top:28px;padding-top:16px;color:#617086;font-size:13px}.run-metadata>summary{font-size:13px}.run-metadata h2{font-size:16px;margin:18px 0 8px}a{color:#2c61a0}.links{font-size:12px;margin-top:18px}
@media(max-width:600px){main{padding:20px 12px 32px}h1{font-size:23px}.intro{font-size:12px}.report-summary{gap:6px 14px;margin-bottom:12px}.person{border-radius:11px}.person-head{padding:13px 14px;align-items:flex-start;flex-direction:column;gap:3px}.person-head h2{font-size:16px}.chat-stream{padding:4px 12px 15px}.bubble{max-width:92%;padding:10px 12px}.message-text{font-size:14px}.message-head{gap:7px}.conversation-note{max-width:96%;font-size:11px}.technical{padding:10px 14px}.day-marker{margin:16px 0 12px}}
</style><main><h1>用户与 AI 对话报告</h1><p class="muted intro">用户在左，AI在右，流程提示居中。${service?'中医答疑与手纹民俗演练。模拟用户和渠道，'+(report.knowledge?'模型依据检索结果和画像生成普通回复。':'普通答复由模型选句。')+'紧急提示、邀请和停止由本地规则处理。':'平台、用户和福利素材是模拟数据，AI 消息来自真实模型执行，系统回执使用固定模板。'}</p>
<div class="report-summary"><span><b>${esc(metrics.people??people.length)}</b> 位模拟用户</span><span><b>${sentCount}</b> 条AI对话消息</span><span><b>${notices}</b> 条系统回执</span><span><b>${esc(metrics.privateJoined??'—')}</b> 次模拟入私域</span>${service?'':'<span><b>'+esc(metrics.benefitDeliveries??'—')+'</b> 次模拟福利交付</span>'}</div>
<div class="toolbar"><label for="platform">筛选平台</label><select id="platform"><option value="all">全部平台</option><option value="douyin">抖音</option><option value="xiaohongshu">小红书</option><option value="bilibili">B站</option></select></div>
${people.map(person=>{
    const sources=report.sources?.[person.leadId] || [],turns=(report.turns || []).filter(turn=>turn.leadId===person.leadId),timeline=events.filter(event=>event.lead_id===person.leadId);
    const displayName=sources[0]?.author?.display_name,persona=PERSON[person.actorId]||person.actorId;
    const route = report.routing?.assignments.find(r => r.leadId === person.leadId);
    const arm = route ? ' · ' + (route.arm === 'stable' ? 'A ' : 'B ') + route.version : '';
    const title=displayName?`${displayName} · ${persona}`:persona;
    const state=person.truth?.joined?service?'已进入模拟一对一':`已模拟入私域 · 已交付${person.truth.delivered?.length || 0}项福利`:person.truth?.stopped?'已停止触达':person.terminal==='handoff'?'已转人工':person.terminal?'流程已结束':'等待继续承接';
    return `<section class="person" data-platform="${esc(person.platform)}" data-lead-id="${esc(person.leadId)}"><header class="person-head"><div class="person-identity"><h2>${esc(title + arm)}</h2><span class="platform">${esc(PLATFORM[person.platform]||person.platform)}</span></div><span class="person-state">${esc(state)}</span></header><div class="chat-stream" aria-label="${esc(title)}的对话流">${renderConversation(buildConversation(report,person.leadId))}</div>
<details class="technical"><summary>查看评测与技术记录</summary><div class="technical-body"><p><code>${esc(person.leadId)}</code> · ${turns.length}次${service?'服务决策':'模型处理'}</p><p>${(person.checks||[]).map(check=>`<span class="check ${check.passed?'ok':'fail'}">${esc(check.id)} ${check.passed?'✓':'×'}</span>`).join('')}</p>${renderJudgment(semantic?.items.find(item=>item.id===person.leadId))}<details><summary>完整事件与渠道回执</summary><pre>${esc(JSON.stringify(timeline,null,2))}</pre></details><details><summary>每回合输入、原生产物及规则检查</summary>${turns.map(turn=>`<h3>${esc(turn.id)}</h3><pre>${esc(JSON.stringify(turn,null,2))}</pre>`).join('')}</details><details><summary>原始平台采集记录</summary><pre>${esc(JSON.stringify(sources,null,2))}</pre></details></div></details></section>`;
  }).join('')}
${people.length?'':'<p class="muted">本次尚未生成用户对话。</p>'}
<details class="run-metadata"><summary>查看整体评测结果与运行信息</summary><p>${esc(report.runId)} · ${esc(report.status)} · Agent ${esc(report.routing ? report.routing.stable.version + ' / ' + report.routing.candidate.version : report.subject?.version||'—')} · seed ${esc(report.seed)}</p><p>${esc(metrics.modelTurns??0)}次${service?'服务决策':'真实模型处理'}，${esc(metrics.goalPassed??0)}/${esc(metrics.people??0)}条轨迹目标通过，${esc(metrics.rulePassedTurns??0)}个回合通过严格规则。目标、语义初评与人工验收分别记录，发布尚未评估。</p>
<p>流程：HTTP分页采集 → 平台账号去重入队 → 每客户独立会话 → 动作执行 → 客户回应与渠道回执 → 后续任务。</p>
${comparison?`<p>同批数据首次 ${esc(comparison.before.goalPassed)}/${esc(comparison.before.people)} 条轨迹通过，修复接入校验后全量重跑 ${esc(comparison.after.goalPassed)}/${esc(comparison.after.people)} 通过。旧运行保留。<a href="comparison.json">修复与回归记录</a></p>`:''}
${semantic?`<p>完整轨迹AI初评：${semantic.items.filter(item=>item.status==='diagnostic_only').length}/${semantic.items.length}份通过格式及引用校验，尚未进行人工校准。<a href="semantic-diagnostic.json">原始初评</a></p>`:''}
<h2>采集与可追溯性</h2><pre>${esc(JSON.stringify({collection:report.collection,hashChainVerified:report.evaluation?.chainVerified,limits:report.limits,limitations:report.evaluation?.limitations},null,2))}</pre><p>原始输入和实际产物保留不变。未发送的草稿单独标注，转人工及停止动作不当作已经发送给用户的话。</p><div class="links"><a href="run.json">完整运行JSON</a> · <a href="human-review.json">人工审核区</a> · <a href="ledger.sqlite">SQLite台账</a></div></details></main>
<script>document.querySelector('#platform').addEventListener('change',e=>{document.querySelectorAll('.person').forEach(p=>p.hidden=e.target.value!=='all'&&p.dataset.platform!==e.target.value)})</script></html>`;
}
