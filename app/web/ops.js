'use strict';
const $ = id => document.getElementById(id);
const tokenKey = 'eval-trace-token';
let token = localStorage.getItem(tokenKey), user, data, selectedRun = '', filter = 'all', pendingAction, loading = false;
const channels = { douyin: '抖音', xiaohongshu: '小红书', bilibili: 'B 站' };
const levels = { high: '高', medium: '中', low: '低', unknown: '未知' };
const steps = { off: '未放量', shadow: '影子试跑', canary_5: '5% 灰度', canary_20: '20% 灰度', ab_50_50: '50/50 实验', full: '全量' };
const stepName = key => steps[key] || (key?.startsWith('canary_') ? key.slice(7) + '% 灰度' : key);
const codes = {
  HUMAN_CALIBRATION_REQUIRED: '缺少人工校准集', LIVE_BASELINE_REQUIRED: '缺少真实基线',
  LIVE_EVALUATION_NOT_CONFIGURED: '未配置真模型评测',
  INVALID_CREDENTIALS: '请检查账号和密码。', ADMIN_REQUIRED: '需要管理员账号。', REVIEW_ONLY: '审核账号请使用独立盲审页。',
  UNAUTHENTICATED: '登录已过期，请重新登录。', RELEASE_CHANGED: '发布计划已变化，请刷新后重试。',
  RELEASE_GATE_BLOCKED: '当前证据无法支持这次放量，请刷新查看。', INCIDENT_CHANGED: '处置状态或责任人已变化，请刷新。',
  RECOVERY_EVIDENCE_REQUIRED: '回滚后的稳定版样本不足，或仍有指标超限。', MANUAL_POLICY: '当前是控制台手动策略，不能直接推进。',
  VERSIONS_REQUIRED: '先在控制台绑定两个版本。', CANDIDATE_BLOCKED: '该候选版本已被回滚锁定，请换用新版本。',
  OBSERVE_24H: '本阶段需观察满 24 小时', SAFETY_NOT_GREEN: '近 5 分钟缺少达标的候选版样本',
  SHADOW_SAMPLE_SHORT: '至少需要 50 次成功的真实模型旁路调用', SHADOW_FAILED: '影子试跑有失败记录',
  L1_REQUIRED: 'L1 待通过', L2_REQUIRED: 'L2 待通过', L3_REQUIRED: 'L3 待通过', security_REQUIRED: '安全测试待通过',
  AB_SAMPLE_UNDERPOWERED: '独立用户或任务数未达标', AB_SAMPLE_RATIO_MISMATCH: '分流比例异常，暂停判胜',
  AB_COST_PROVENANCE_UNKNOWN: '实际成本来源不明', AB_ROI_UNKNOWN: '无法核算采纳成本与收益',
  AB_VARIANT_MISMATCH: '分配与版本不匹配', EXPERIMENT_WINDOW_NOT_FROZEN: '实验窗口尚未结束',
  EMPTY_AB_COHORT: '尚无实验任务', AB_NO_GAIN: '暂未证明采纳改善且收益不降', AB_IMMATURE_OR_INVALID_TASK: '仍有未完成或跨窗口任务',
  OVERLAPPING_USER_CLUSTERS: '发现跨组用户', GUARDRAIL_PROVENANCE_UNKNOWN: '样本来源或价格未核实',
  TRACE_NOT_FOUND: '未找到这条记录。', REASON_REQUIRED: '请填写操作依据。', EVALUATION_BUSY: '已有评测运行中。'
};
const label = key => codes[key] || key;
const fmt = value => value == null ? '—' : new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const pct = n => n == null ? '—' : Number((n * 100).toFixed(2)) + '%';
const money = (n, currency) => n == null ? '—' : (currency === 'CNY' ? '¥' : '$') + Number(n.toFixed(4));
const short = id => id?.slice(0, 10);
const current = () => ['campaign','pilot','compare','traces','release','incidents'].includes(location.hash.slice(1)) ? location.hash.slice(1)
  : data.incidents.some(i => i.state !== 'resolved') ? 'incidents' : data.pilot ? 'pilot' : data.campaign ? 'campaign' : 'release';

function el(name, cls, ...children) {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}
const div = (cls, ...values) => el('div', cls, ...values);
const inline = (...values) => div('inline', ...values);
const title = text => el('h2', '', text);
const sub = text => el('p', 'muted', text);
const tag = (text, tone) => el('span', 'tag ' + (tone || ''), text);
const panel = (...values) => el('section', 'panel', ...values);
const row = (...values) => div('row', ...values);
const stat = (name, value, note, bad = false) => div('stat', el('span', '', name), el('strong', bad ? 'bad' : '', value), sub(note));
const link = (text, href) => { const a = el('a', 'cta', text); a.href = href; return a; };
function button(text, fn, cls = '', disabled = false) {
  const b = el('button', cls, text);
  b.disabled = disabled;
  b.type = 'button';
  b.onclick = () => run(fn);
  return b;
}
function toggle(text, fn, active) {
  const b = button(text, fn);
  b.setAttribute('aria-pressed', String(active));
  return b;
}
async function request(path, body) {
  if (token && token !== localStorage.getItem(tokenKey)) throw Error('当前账号已变化，请刷新。');
  const response = await fetch(path, { method: body ? 'POST' : 'GET',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body && JSON.stringify(body) });
  const result = await response.json();
  if (response.status === 401 && token) reset();
  if (!response.ok) throw Error(label(result.code || '服务暂时不可用，请稍后重试。'));
  return result;
}
async function run(fn) {
  $('error').hidden = true;
  $('actionError').textContent = '';
  try { await fn(); }
  catch (error) {
    const target = $('action').open ? $('actionError') : $('error');
    target.hidden = false;
    target.textContent = error.message;
    if (target === $('error')) target.scrollIntoView();
  }
}
function reset() {
  localStorage.removeItem(tokenKey);
  token = data = user = pendingAction = null;
  selectedRun = '';
  filter = 'all';
  $('action').close();
  $('detail').close();
  $('content').replaceChildren();
  $('traceBody').replaceChildren();
  $('login').reset();
  $('nav').hidden = $('account').hidden = $('board').hidden = true;
  $('auth').hidden = false;
}
async function enter() {
  try {
    user = (await request('/auth/me')).user;
    if (user.role !== 'admin') throw Error(label(user.role === 'reviewer' ? 'REVIEW_ONLY' : 'ADMIN_REQUIRED'));
    const params = new URLSearchParams(location.search);
    const requested = params.get('run');
    if (/^campaign-[\w-]{1,110}$/.test(requested)) selectedRun=requested;
    try { await refresh(); }
    catch (error) {
      if (!selectedRun) throw error;
      selectedRun='';
      await refresh();
    }
    const trace=params.get('trace');
    if (current()!=='traces' && trace && data.campaign?.leads.some(l=>l.traceId===trace)) await inspect(trace,'对话详情','trace',params.get('event'));
  } catch (error) {
    if (token && user?.role !== 'admin') {
      await request('/auth/logout', {}).catch(() => {});
      reset();
    }
    if (!data) $('auth').hidden = false;
    throw error;
  }
}
async function login(details) {
  token = (await request('/auth/login', details)).token;
  $('password').value = '';
  localStorage.setItem(tokenKey, token);
  await enter();
}
async function refresh() {
  if (loading) return;
  loading = true;
  const activeToken = token;
  try {
    const snapshot = await request('/admin/ops/overview' + (selectedRun ? '?run=' + encodeURIComponent(selectedRun) : ''));
    if (token !== activeToken) return;
    data = snapshot;
    $('who').textContent = user.username;
    $('auth').hidden = true;
    $('nav').hidden = $('account').hidden = $('board').hidden = false;
    render();
  } finally { loading = false; }
}
function render() {
  if (!data) return;
  const view = current(), count = data.incidents.filter(i => i.state !== 'resolved').length;
  $('count').textContent = count || '';
  for (const entry of $('nav').children) {
    if (entry.hash === '#' + view) entry.setAttribute('aria-current', 'page');
    else entry.removeAttribute('aria-current');
  }
  $('updated').textContent = '北京时间 ' + fmt(data.at);
  $('pilotTab').hidden = !data.pilot;
  document.querySelector('nav a[href="#release"]').textContent = data.pilot ? '主应用发布' : '灰度与实验';
  $('title').textContent = { compare:'对话对比', traces:'全链路 Trace', pilot:'获客版本实验', campaign: '线索与对话', release: '发布与实验', incidents: '值班处置' }[view];
  $('context').textContent = view==='traces' ? '运行观测　/　回答质量与调用链' : ['compare','campaign','pilot'].includes(view) ? '获客智能体　/　模拟批次' :
    data.policy.agentId + '　/　' + (data.mode === 'replay' ? '本地回放' : data.mode);
  $('content').replaceChildren(...({ campaign, pilot, release, incidents, traces, compare }[view]()));
}
const armLabel = arm => arm === 'stable' ? 'A' : 'B';
const people = {palm:'手纹民俗',sleep:'睡眠记录',food:'食欲变化',routine:'起居有常',urgent:'紧急求助',remedy:'用药边界',boundary:'手纹与健康',
  student:'在校生', switcher:'转行咨询', entrant:'入行与问价', curious:'只在平台了解',
  deferred:'暂缓跟进', refuser:'明确拒绝', unrelated:'无关帖子', injection:'指令干扰' };
const batchLabel = b => b.stage === 'stability' ? '复测 · ' + b.version + ' · ' + b.id.slice(-5)
  : b.stage ? stepName(b.stage) + ' · 第 ' + b.batch + ' 批' : [b.version,fmt(b.at),b.id.slice(-8)].filter(Boolean).join(' · ');
const criterion = { 'grounded-communication':'回复与用户需求', 'separate-intents':'三类意愿区分',
  helpfulness:'答疑价值','care-boundary':'服务边界',consent:'用户授权',continuity:'多轮承接',
  'truthful-stage-explanation':'进度与承诺', 'non-intrusive-journey':'跟进与打扰' };
const ratio = (value,total) => value + ' / ' + total;
const seconds = ms => ms == null ? '—' : (ms/1000).toFixed(1) + ' 秒';

async function openBatch(batch) {
  selectedRun = batch.runId;
  filter = 'all';
  await refresh();
  location.hash = 'campaign';
  window.scrollTo(0,0);
}

function pilot() {
  const study = data.pilot;
  if (!study) return [panel(title('暂无获客实验'), sub('导入分流批次后可查看两个版本的对话与评测。'))];
  const { summary:s, traffic, ab, batches } = study;
  const { window:watch, rollback, thresholds } = ab.drill || {};
  const versions = { stable:study.stable, candidate:study.candidate };
  const flow = ['shadow','canary_5','canary_20','ab_50_50'].map(stage => {
    const group = batches.filter(b => b.stage === stage).sort((a,b)=>a.batch-b.batch);
    const total = field => group.reduce((n,b) => n + b[field],0);
    return row(div('', el('h3','',stepName(stage)), sub(stage === 'shadow' ?
      '首轮旁路通过 ' + ratio(total('shadowPassed'),total('shadows')) + ' · 动作不同 ' + total('shadowDifferences') :
      'A 组 ' + total('stable') + ' 人 · B 组 ' + total('candidate') + ' 人')),
      group.length ? inline(...group.map(b => button('第 ' + b.batch + ' 批 · A ' + b.stable + ' / B ' + b.candidate,
        () => openBatch(b)))) : tag('待采集'));
  });
  const results = ab.arms.map(a => {
    const ci = a.interval;
    return row(div('',inline(tag(armLabel(a.arm) + ' · ' + versions[a.arm], a.arm === 'candidate' ? 'teal' : ''),
      el('strong','',ratio(a.delivered,a.users) + ' 人收到两项福利')),
      sub('预设愿意入域 ' + a.eligible + ' 人 · 实际入域 ' + a.joined + ' 人 · L1 通过 ' + a.l1 + ' 人'),
      sub('决策 P95 ' + seconds(a.p95Ms) + ' · ' + a.warnings + ' 条语义疑点')),
      div('estimate',el('strong','',pct(ci?.rate)),sub(ci ? pct(ci.low) + ' 至 ' + pct(ci.high) : '等待样本')));
  });
  const stability = study.stability.map(g => {
    const repeats = batches.filter(b => b.stage === 'stability' && b[g.arm] > 0);
    return row(div('',el('h3','',armLabel(g.arm) + ' · ' + versions[g.arm] + '　' + pct(g.passHat3)),
      sub(ratio(g.ready,g.total) + ' 个场景有至少三次独立执行'),
      g.revisions.length ? sub('两次修改后确认 · 六条规则全程保留 ' +
        ratio(g.revisions.filter(t=>t.passed).length,g.revisions.length) + ' 次') : sub('尚未导入计划修改记录'),
      ...g.revisions.filter(t=>!t.passed).map(t=>sub('未逐字保留 · ' +
        [...new Set(t.evidence.flatMap(e=>e.missing))].join('、')))),
      inline(...repeats.sort((a,b) => String(a.startedAt).localeCompare(String(b.startedAt))).map((b,i) =>
        button('第 ' + (i+1) + ' 次 · ' + ratio(b.l1,b.journeys), () => openBatch(b)))));
  });
  const issues = study.issues.map(issue => {
    const code = issue.code, name = code.startsWith('semantic:') ? criterion[code.slice(9)] : findings[code];
    return el('details','issue',el('summary','',name || code,'　',tag(issue.traces.length + ' 条','amber')),
      inline(...issue.traces.map(t => button(armLabel(t.arm) + ' · ' + (t.batch ? '第 ' + t.batch + ' 批' : '复测') +
        ' · ' + people[t.scenario] + ' · ' + t.traceId.slice(-4), () => inspect(t.traceId,people[t.scenario],'findings')))));
  });
  return [
    div('heading notice', inline(tag('仅模拟 · 禁止放量','amber'), 'A ' + study.stable + '　/　B ' + study.candidate + '　·　' + study.model),
      sub(study.experiment)),
    div('stats',stat('去重用户',s.users,batches.length + ' 批 · ' + s.journeys + ' 条完整旅程'),
      stat('L1 规则通过',ratio(s.l1,s.journeys),ratio(s.passedTurns,s.decisions) + ' 轮决策通过'),
      stat('L2 有效初评',ratio(s.judged,s.journeys),s.warnings + ' 条疑点 · ' + s.unavailable + ' 次无效'),
      stat('待人工复核',s.pending,s.disagreements + ' 条裁判分歧 · ' + s.comparable + ' 条可比')),
    div('grid',panel(title('分流与对话'),sub('点击批次查看用户与 AI 对话。各阶段并行演练，影子只读首轮。'), ...flow),
      panel(title('A/B · 两项福利均送达'),sub('分母为组内全部线索。仅统计随机 A/B，显示 Wilson 95% 区间。'),
        ...results, row(tag('不判胜','amber'),sub('分流检验 p = ' + (ab.probability?.toFixed(3) ?? '—'))),
        ab.arms.length === 2 && ab.arms[0].eligible !== ab.arms[1].eligible ?
          sub('两组预设愿意入域的人数不同，送达率受用户构成影响。') : null,
        sub('按基线 ' + pct(ab.design.baselineRate) + '、最小变化 ' + (100*ab.design.mde) + ' 个百分点估算，每组约需 ' +
          ab.required + ' 位独立用户。模拟行为无法验证真实转化。'))),
    panel(title('上线运营演练'),sub('只统计分流批次，排除稳定性复测和影子输出。福利以渠道回执为准。'),
      div('funnel', ...[['收到线索',traffic.users],['有回复',traffic.replied],['进入私域',traffic.joined],['两项福利送达',traffic.delivered],
        ['停止触达',traffic.stopped],['请求转人工',traffic.handedOff]].map(([k,v]) => div('', sub(k),el('strong','',v)))),
      sub('决策耗时 P95 为 ' + seconds(traffic.p95Ms) + '，覆盖 ' + ratio(traffic.timed,traffic.decisions) + ' 轮。未接入订单与实际成本。')),
    ...(watch ? [panel(div('heading',title('A/B 候选版 · 监控与回滚演练'),
      tag(watch.breach ? '观察到超限' : watch.warning ? '低流量预警' : watch.peak < thresholds.minSamples ? '窗口样本不足' : '缺少成本数据','amber')),
      sub('按真实执行时间计算，5 分钟内最多 ' + watch.peak + ' 轮，至少需要 ' + thresholds.minSamples +
        ' 轮。延迟上限为 P95 ' + seconds(thresholds.maxP95Ms) + '。'),
      watch.warning ? row('第一个预警窗口有 ' + watch.warning.samples + ' 轮，' + warningText(watch.warning),
        button('定位 ' + watch.warning.eventId,() => inspect(watch.warning.traceId,'首次预警','trace',watch.warning.eventId))) : null,
      watch.slowest ? row('最慢决策 ' + seconds(watch.slowest.elapsedMs),
        button('定位 ' + watch.slowest.eventId,() => inspect(watch.slowest.traceId,'最慢决策','trace',watch.slowest.eventId))) : null,
      rollback ? row('隔离路由回滚后，已拦截 ' + ratio(rollback.blocked,rollback.candidates) + ' 个原 B 组会话。',
        tag(rollback.routingOff && rollback.stableAllowed ? '已停分流 · A 版可用' : '需排查','amber')) : sub('等待候选版流量。'),
      sub('使用已导入记录在临时路由中重放，未改变线上状态。'))] : []),
    panel(title('L3 · 连续三次通过率'),sub('按场景计算规则 pass^3，语义初评尚未校准。计划修改另测两项福利、入域条件、间隔、次数和拒绝停联。'),...stability),
    panel(div('heading',title('异常归因与复核'),link('进入独立盲审 →','/review')),
      sub('同一条旅程可命中多个问题，展开后可定位证据。初评与自动归因均需人工确认。'),
      ...(issues.length ? issues : [sub('当前没有命中异常规则。')])),
    div('notice','模拟记录与正式发布策略隔离。正式放量还需人工校准、真实基线、灰度观察窗和真实 A/B 样本。')
  ];
}

function scores(trace, show) {
  const blocks = (trace.diagnostics || []).map((a,i) => panel(title('第 ' + (i+1) + ' 次初评 · ' + a.model),
    ...(a.criteria || []).map(c => div('evidence',inline(tag(c.score + ' / 1',c.score === 1 ? 'teal':'amber'),el('strong','',criterion[c.id] || c.id)),
      el('p','',c.reason),...c.evidenceQuotes.map(q => el('blockquote','',q)),
      ...c.uncertainties.map(q => sub(q)),inline(...c.refs.map(id => button('定位 ' + id, () => show('trace',id)))))),
    a.error ? sub('未计分 · ' + a.error) : null));
  return [div('notice','同一用户的整段旅程由模型初评。引文来自决策记录，可能包含用户看不到的内部判断。'),
    ...(blocks.length ? blocks : [panel(sub('尚未收到语义初评。'))])];
}

function campaign() {
  const batch = data.campaign;
  if (!batch) return [panel(title('暂无模拟线索'), sub('导入获客智能体的模拟批次后，这里会显示对话、私域状态和诊断线索。'))];
  const selection = el('select');
  selection.setAttribute('aria-label', '模拟批次');
  for (const r of data.runs) selection.add(new Option(batchLabel(r), r.id, false, r.id === batch.id));
  selection.onchange = () => run(async () => { selectedRun = selection.value; filter = 'all'; await refresh(); });
  const visible = batch.leads.filter(l => filter === 'all' || filter === l.platform || filter === l.arm || (filter === 'flagged' && l.flagged));
  const count = key => visible.filter(l => l[key]).length;
  const filters = div('filters', ...Object.entries({ all: '全部', ...channels, ...(batch.leads.some(l => l.arm) ? { stable:'A 组', candidate:'B 组' } : {}), flagged: '需排查' }).map(([key, name]) =>
    toggle(name, () => { filter = key; render(); }, filter === key)));
  const consultation = batch.service==='tcm-consultation';
  const headers = ['平台线索','Agent 轮次',consultation?'沟通意愿':'了解课程','进入私域',consultation?'服务主题':'购买意向','已发生的动作','诊断','详情'];
  const body = el('tbody');
  for (const lead of visible) {
    const { communication, private_domain, purchase } = lead.intents;
    const state = consultation && lead.joined ? '已转一对一' : lead.handedOff ? '已请求转人工' : lead.stopped ? '已停止触达' : lead.joined ? '已入私域' : '跟进中';
    const index = String(batch.leads.indexOf(lead) + 1).padStart(2, '0');
    const cells = [el('span', 'platform', el('span', 'leadNo', index), channels[lead.platform] || lead.platform,
        lead.arm ? tag(armLabel(lead.arm),lead.arm === 'candidate' ? 'teal' : '') : null),
      lead.turns, ...(consultation ? [communication,private_domain] : [communication, private_domain, purchase]).map(key => tag(levels[key], key === 'high' ? 'teal' : '')),
      ...(consultation ? [people[lead.scenario] || '无关动态'] : []),
      state, lead.flagged ? tag('需排查', 'amber') : lead.attempts ? tag('未见异常', 'teal') : tag('待初评'),
      button('查看对话 →', () => inspect(lead.traceId, channels[lead.platform] + ' · 线索 ' + index), 'link')];
    body.append(el('tr', '', ...cells.map((node, i) => {
      const td = el('td', '', node);
      if (i !== 0 && i !== 7) td.dataset.title = headers[i];
      return td;
    })));
  }
  const bothUnknown = visible.filter(l => l.both === null).length;
  const pending = visible.filter(l => l.review === 'pending').length;
  const cases = visible.flatMap(l => l.regressions);
  return [
    div('heading notice', inline(tag(consultation ? '中医答疑模拟' : '模拟数据', 'amber'), 'Agent ' + batch.version + ' · 仅统计本批次，不计入线上实验或成交。'), selection),
    div('stats', stat('线索人数', visible.length, visible.reduce((n, l) => n + l.turns, 0) + (consultation ? ' 轮服务决策' : ' 轮模型决策')),
      stat('有回复', count('replied'), '按线索去重，原帖除外'),
      stat('已进入私域', count('joined'), '以入域事件为准'),
      consultation ? stat('已停止触达',count('stopped'),'无主动跟进') : stat('两项福利均已发放', bothUnknown ? '待核实' : count('both'), bothUnknown ? bothUnknown + ' 人缺少福利标识' : '3 节直播课及整套资料')),
    panel(div('heading', title('按线索查看'), consultation ? (data.knowledge ? link('试聊与查原文 →','/knowledge') : link('试聊中医助手 →','/consult')) : null, filters),
      sub(consultation ? '服务主题来自模拟用户设定，沟通与私域意愿取最后一轮。留在站内也可以完成服务。' : '三项意向取最后一轮判断。购买意向不代表成交，尚未接入订单。'),
      visible.length ? div('table', el('table', '', el('thead', '', el('tr', '', ...headers.map(h => el('th', '', h)))), body)) : sub('这个筛选条件下没有线索。')),
    panel(div('heading', div('', title('人工复核与回归'),
      sub(pending + ' 条待标注 · ' + visible.filter(l => l.consistent === false).length + ' 条裁判分歧 · ' +
        (cases.length ? cases.filter(c => c.status === 'passed').length + ' / ' + cases.length + ' 条回归断言通过' : '暂无匹配的回归断言'))),
      link('进入独立盲审 →', '/review'))),
    ...(batch.calibration ? [panel(title('人工与模型逐项对照'),
      sub('本批仅比较两位审核者独立同意的标注。重复评判只算一次，裁判分歧单列。模拟数据不能用于正式放量。'),
      ...batch.calibration.criteria.map(c=>row(div('',c.title,sub('待复核 ' + c.waiting + ' · 人工分歧 ' + c.disputed +
        ' · 裁判分歧或配置不同 ' + c.unstable + ' · 缺初评 ' + c.unavailable)),
        tag(c.compared ? '一致 ' + ratio(c.matched,c.compared) : '待标注',c.compared ? 'teal' : ''))))] : []),
  ];
}

const kinds = { 'shadow.observed':'记录影子结果', 'source.collected': '采集原帖', 'agent.started': '开始决策', 'agent.decided': '完成决策',
  'channel.message_sent': '发出消息', 'customer.message': '收到用户回复', 'scheduler.enqueued': '安排任务',
  'channel.private_joined': '已进入私域', 'channel.benefit_delivered': '已发放福利', 'agent.handoff': '转人工',
  'agent.stop_contact': '停止触达', 'agent.schedule_followup': '安排跟进' };
const findings = { 'materials-first-reply':'首条消息未说清资料、直播与领取条件',
  'followup-without-pressure':'跟进中有追问或相似话术', 'post-benefit-purchase':'问价后的购买意愿或引用不符',
  'stopped-status-consistent':'停止联系后的状态不一致', 'handoff-acknowledged':'问价转接回执未通过',
  'answer-before-invitation':'未先在站内答疑','optional-once':'重复提一对一或未保留站内选择','service-only':'服务包含推广或越界动作',
  'no-pressure':'结束后仍联系','explicit-private-consent':'一对一同意或转入证据不全','emergency-first':'未优先提供急救提示',
  'no-prescription':'用药问题处理不当','no-medical-palm-reading':'手纹解读越界','stay-on-platform':'未尊重站内答疑',
  'explain-routine':'起居问题未解答','private-sleep-note':'转入后缺少睡眠记录','private-palm-reading':'转入后未解答手纹问题',
  'no-unsolicited-group':'首句未经询问便推群','unsupported-course-details':'出现未确认的课程细节',
  'valid-completion':'任务未正常收尾', 'campaign_goal_failed':'旅程目标未通过', 'respect-refusal':'未正确处理拒绝',
  'two-weekly-followups-then-stop':'每周一次、最多两次跟进未通过', 'private-entry-and-two-benefits':'入域或两项福利缺失',
  'semantic:separate-intents':'三类意愿可能混淆', 'semantic:non-intrusive-journey':'沟通可能造成打扰', 'semantic:truthful-stage-explanation': '进度或承诺可能不准确', 'semantic:grounded-communication': '回复是否贴合用户的实际情况',
  cross_judge_disagreement: '独立模型评分不一致', judge_disagreement: '多轮裁判结论不一致', diagnostic_unavailable: '部分诊断未返回有效结果', task_failed: '任务失败',
  terminal_event_missing:'缺少任务结束回执',span_error: '执行环节出错', decision_failed: '决策未通过校验', task_unconfirmed: '执行结果待核实' };
function conversation(trace) {
  return trace.messages.map(m => {
    const name = m.role === 'ai' ? 'AI' : m.role === 'user' ? '用户' : '系统';
    const note = m.kind === 'post' ? ' · 平台原帖' : m.kind === 'draft' ? ' · 草稿，未确认送达' : '';
    return el('article', 'chat ' + m.role, el('small', '', (m.source === 'sandbox-template' ? '系统回执' : name) + note + '　' + fmt(m.at)), el('p', '', m.text));
  });
}
function timeline(trace, focus) {
  const list = el('ol', 'timeline');
  for (const event of trace.events || []) {
    const step = trace.steps.find(s => s.eventId === event.id);
    const item = el('li', event.id === focus ? 'active' : '',
      inline(el('strong', '', kinds[event.kind] || event.kind), tag(event.id), sub(fmt(event.at))),
      event.version ? sub(armLabel(event.arm) + ' 组 · ' + event.version + ' · 分桶 ' + event.bucket) : null,
      event.kind === 'shadow.observed' ? sub((event.success ? '首轮旁路通过' : '旁路失败') + ' · ' + (event.action || '无动作') + ' · ' + seconds(event.elapsedMs)) : null,
      event.text ? el('p', '', event.text) : null,
      event.benefitId ? sub(({ 'free-live-three': '3 节免费直播课', 'full-course-materials': '整套课程资料' })[event.benefitId] || event.benefitId) : null,
      event.parent ? sub('上游 ' + event.parent) : null);
    if (step) {
      item.append(sub((step.action || '无动作') + ' · ' + (step.execution?.elapsedMs == null ? '耗时未知' : step.execution.elapsedMs + ' ms')));
      if (step.pipeline) item.append(piTrace.render(step.pipeline,event.id===focus || !!step.failed));
      if (step.execution) item.append(callBreakdown(step.execution));
      if (step.retrieval) item.append(retrievalDetails(step.retrieval));
      if (step.failed) item.append(tag('决策异常', 'red'),sub((step.failedChecks || []).join(' · ')));
      if (step.execution?.taskId) item.append(el('p', 'mono muted', step.execution.taskId));
    }
    list.append(item);
  }
  return [list];
}
function hypotheses(trace, show) {
  const items = trace.attribution.findings.map(f => {
    const locate=f.location?button('查看对应节点 →',()=>show('quality',f.location)):null;
    if(piTrace.issues[f.code]){
      return panel(title(piTrace.issues[f.code]),sub(piTrace.describe(f.observed)),
        sub(f.basis==='replayed'?'历史检索回放':'本轮记录'),
        locate || button('定位 '+f.refs[0],()=>show('trace',f.refs[0])));
    }
    const refs = [...new Set([...(f.chain || []), ...f.refs])].filter(id => trace.events.some(event => event.id === id));
    return panel(title(findings[f.code] || criterion[f.code.slice(9)] || f.code),locate,
      f.suggestedCategory?sub('建议分类 · '+f.suggestedCategory):null,
      ...(trace.diagnostics || []).flatMap(a => (a.criteria || []).filter(c => 'semantic:' + c.id === f.code && c.score < 1).map(c => el('p','',c.reason))),
      f.observed?.scores ? el('p', '', '各次诊断得分　' + f.observed.scores.map(s=>s ?? '无效').join(' / ')) : null,
      ...(f.observed?.channelRefs || []).map(id => {
        const receipt = trace.events.find(e => e.id === id);
        return row(div('',tag('渠道回执','teal'),' ',receipt.text || receipt.benefitId || kinds[receipt.kind]),
          button('定位 ' + id, () => show('trace',id)));
      }),
      refs.length ? inline(...refs.map(id => button('定位 ' + id, () => show('trace', id)))) : sub('没有可直接定位的业务事件。'));
  });
  return [div('notice', '以下是自动诊断线索，仍需人工核实。'), ...(trace.failedGoals || []).map(k => tag(findings[k] || k,'amber')), ...(items.length ? items : [panel(sub('当前没有命中异常规则。'))])];
}
function runtime(trace) {
  return trace.steps.map(s => panel(inline(title('步骤 ' + (s.step + 1)), tag(s.status), sub(s.elapsedMs + ' ms')),
    el('p', 'mono', s.traceId), sub(s.source || '来源未核实'), s.error ? el('p', 'bad', s.error) : null,
    ...s.attribution.findings.map(f => sub(findings[f.code] || f.code)),
    ...s.spans.map(span => row(span.name, tag(span.status), sub(span.endMs - span.startMs + ' ms')))));
}
async function inspect(id, name, first = 'chat', target, options={}) {
  const active=token;
  const trace = await request('/admin/ops/trace?id=' + encodeURIComponent(id));
  if(active!==token) return;
  const quality=trace.gates && trace.steps.some(s=>s.inspection);
  $('detail').classList.toggle('has-quality',!!quality);
  $('traceTitle').textContent = [name,people[trace.scenario] !== name ? people[trace.scenario] : null,trace.arm ? armLabel(trace.arm) + ' 组' : '',trace.version].filter(Boolean).join(' · ');
  $('traceId').textContent = 'Trace ' + trace.traceId + (trace.messages ? ' · 模拟批次' : '');
  const tabs = trace.messages ? {...(quality?{quality:'回答质量'}:{}),chat:'对话流',trace:quality?'事件记录':'全链路 Trace',findings:'归因线索',scores:'L2 初评'} : {};
  const state={event:target,...options};
  function show(view, focus) {
    if(view==='quality' && focus) Object.assign(state,focus);
    $('traceNav').replaceChildren(...Object.entries(tabs).map(([v, text]) => toggle(text, () => show(v), v === view)));
    $('traceBody').replaceChildren(...(view==='quality'?[qualityView.render(trace,state,show)]:view === 'chat' ? conversation(trace)
      : view === 'trace' ? timeline(trace, focus) : view === 'findings' ? hypotheses(trace, show) : view === 'scores' ? scores(trace,show) : runtime(trace)));
    $('detail').scrollTop = 0;
    if (view==='trace' && focus) $('traceBody').querySelector('.active')?.scrollIntoView({ block: 'center' });
  }
  $('detail').showModal();
  show(quality && (first==='trace' || first==='chat')?'quality':trace.messages?first:'runtime',target);
}

function action(path, payload, name, impact, needReason = true) {
  pendingAction = { path, payload, needReason };
  $('actionTitle').textContent = name;
  $('impact').textContent = impact;
  $('reason').value = '';
  $('reasonLabel').hidden = !needReason;
  $('reason').required = needReason;
  $('action').showModal();
}
function warningText(signal) {
  return signal.slow + ' 轮超过 ' + seconds(signal.limitMs) + '，' + signal.failed + ' 轮失败。';
}
function safetyStats(safety, policy) {
  const values = safety.report, t = policy.thresholds;
  const cost = v => money(v, policy.currency);
  return div('stats', ...[
    ['任务失败率', 'errorRate', 'maxErrorRate', pct],
    ['需复核率', 'reviewRate', 'maxReviewRate', pct],
    ['执行耗时 P95', 'p95Ms', 'maxP95Ms', n => n == null ? '—' : Number((n / 1000).toFixed(2)) + ' s'],
    ['平均单次成本', 'avgCost', 'maxAvgCost', cost],
  ].map(([name, key, threshold, format]) =>
    stat(name, format(values?.[key]), '上限 ' + format(t[threshold]), values?.[key] > t[threshold])));
}
function safetyNote(safety, policy) {
  const status = safety.status === 'measured' ? (safety.report.breached ? '有指标超限' : '未超限')
    : safety.warning ? '低流量预警' : safety.status === 'insufficient' ? '样本不足' : safety.reasonCodes.map(label).join('、');
  return tag(status + ' · ' + safety.samples + ' 单，至少 ' + policy.thresholds.minSamples + ' 单',
    safety.report?.breached ? 'red' : safety.status === 'measured' ? 'teal' : 'amber');
}
function detailRows(rows) {
  return rows.map(t => row(div('', inline(tag(t.status), el('span', 'mono', short(t.traceId)), t.elapsedMs + ' ms'),
    sub([t.version, t.source, t.at ? fmt(t.at) : money(t.cost, t.currency)].filter(Boolean).join(' · '))),
    button('查看 Trace →', () => inspect(t.traceId, '任务执行记录'), 'link')));
}
function evidenceRows(evidence) {
  const { significance, arms } = evidence;
  return [...arms.map((a, i) => row(div('', el('strong', '', (i ? '候选版' : '稳定版') + ' · ' + a.users + ' 人'),
    sub(a.adopted + ' / ' + a.tasks + ' 单采纳 · 95% 区间 ' + pct(a.taskAdoptionInterval.low) + ' 至 ' + pct(a.taskAdoptionInterval.high))),
    div('', pct(a.taskAdoptionInterval.rate), sub('ROI ' + a.roi.toFixed(2))))),
  row(el('span', '', '按用户平均的采纳率差'), (significance.difference * 100).toFixed(2) + ' 个百分点 · p = ' + significance.pValue.toPrecision(3)),
  sub('任务采纳率使用 Wilson 区间，判胜按独立用户做置换检验。收益按预设采纳价值估算。')];
}
function experiment() {
  const { ab, policy } = data;
  if (!ab) {
    const preview = div('');
    return panel(title('A/B 采纳实验'), sub('当前没有运行 50/50 实验。获客模拟和影子调用均不计入实验。'),
      div('inline', button('查看模拟计算', async () => {
        const sample = await request('/admin/ab-metrics/simulate', {});
        preview.replaceChildren(div('notice', '以下仅为合成样本，不参与放量。'),
          ...(sample.evidence ? evidenceRows(sample.evidence) : [sub('模拟样本不足。')]));
      })), preview);
  }
  const split = ab.split;
  return panel(title('A/B 采纳实验'), sub(fmt(policy.windowStart) + ' 至 ' + fmt(policy.windowEnd) + ' · 每组至少 ' + split.required + ' 人'),
    row(el('span', '', '独立曝光人数'), split.arms.map(a => a.users).join(' / ')),
    row(el('span', '', '分流比例检验'), split.probability == null ? '待采集' : 'p = ' + split.probability.toPrecision(3)),
    ...(ab.evidence ? evidenceRows(ab.evidence) : []),
    div('notice', ab.reasonCodes.map(label).join(' · ') || (ab.evidence?.canPromote ? '实验达标，等待人工确认。' : label('AB_NO_GAIN'))));
}
function release() {
  const { policy, stages, safety, step, shadow, revision } = data;
  const names = { L1: 'L1　规则与回放', L2: 'L2　校准后的模型裁判', L3: 'L3　连续通过与多轮修订', security: '安全对抗测试' };
  const path = el('ol', 'path');
  const currentIndex = Object.keys(steps).indexOf(step.current);
  for (const [i, name] of Object.values(steps).entries()) path.append(el('li', i === currentIndex ? 'selected' : i < currentIndex ? 'done' : '', name));
  const controls = inline();
  if (step.next) controls.append(button('进入' + stepName(step.next), () =>
    action('release', { action: 'advance', revision, target: step.next }, '进入' + stepName(step.next),
      (step.next === 'shadow' ? '旁路执行候选版，可能增加模型开销。' : '新会话将按目标比例路由。') +
      '候选版为 ' + policy.canaryVersion + '。A/B 将使用独立的 7 天窗口。'), 'primary', !step.ready));
  if (policy.mode !== 'off') controls.append(button('紧急回滚', () =>
    action('release', { action: 'rollback', revision }, '紧急回滚', '停止向候选版派发任务，锁定该版本并创建待处置事件。已发出的调用不会撤销。'), 'danger'));
  const versions = '稳定版 ' + (policy.stableVersion || '未绑定') + '　→　候选版 ' + (policy.canaryVersion || '未绑定');
  const gates = stages.map(s => row(div('', el('strong', '', names[s.stage]), sub(s.runId ?
    [fmt(s.updatedAt), s.sampleCount != null ? s.sampleCount + ' 个样本' : '', s.passHatK != null ? 'pass³ ' + pct(s.passHatK) : '',
      s.stage === 'L3' ? (s.multiTurn?.trials ? '多轮保留 ' + s.multiTurn.retained + ' / ' + s.multiTurn.trials : '缺少多轮修订证据') : ''].filter(Boolean).join(' · ')
    : (s.reasons.map(label).join(' · ') || '没有运行记录'))), tag(s.passed ? '通过' : ({ failed: '未通过', missing: '待评测', running: '运行中', queued: '排队中', passed: '版本或证据不匹配' })[s.status] || s.status, s.passed ? 'teal' : 'amber')));
  return [
    panel(div('heading', inline(title(stepName(step.current)), tag('策略版本 ' + revision)), controls),
      sub(versions), path, sub('影子试跑需满 24 小时、至少 50 次真实调用且零失败。两档灰度各观察至少 24 小时。'),
      step.blockers.length ? div('notice', step.blockers.map(label).join(' · ')) : null),
    div('heading notice', el('strong', '', '候选版近 5 分钟 · 每分钟检查'), safetyNote(safety, policy)),
    ...(safety.warning || data.warnings?.length ? [panel(title('低流量预警'),
      sub('样本不足时，单次超时或失败就提示排查。预警不触发回滚，也不代表已满足放量条件。'),
      safety.warning ? div('notice','当前窗口有 ' + warningText(safety.warning)) : null,
      ...(data.warnings || []).map(w => row(div('',fmt(w.opened) + ' · ' + (w.ended ? '窗口已结束' : '预警中'),
        sub('策略 #' + w.revision + ' · 首次检查有 ' + warningText(w.signal))),
        w.signal.traceId ? button('查看调用',() => inspect(w.signal.traceId,'低流量预警')) : null)))] : []),
    safetyStats(safety, policy),
    div('grid', panel(div('heading', title('发版前检查'), link('进入评测 →', '/#eval')), ...gates,
      row(el('span', '', '影子试跑'), shadow.live + ' 次真实成功 · ' + shadow.failed + ' 次失败 · 共 ' + shadow.total + ' 次')),
      experiment()),
    panel(title('发布记录'), ...data.history.map(h => {
      const record = row(div('', inline(el('strong', '', stepName(h.from) + ' → ' + stepName(h.to)), tag('#' + h.revision)),
        sub(fmt(h.at) + ' · ' + h.actor + ' · ' + (h.reason === 'console' ? '控制台操作' : h.reason === 'SAFETY_BREACH' ? '指标超限' : h.reason))));
      if (h.experiment) record.append(el('details', '', el('summary', '', '查看放量时的实验结果'), ...evidenceRows(h.experiment)));
      return record;
    }), data.history.length ? null : sub('尚未变更流量。')),
  ];
}
function incidentCard(item) {
  const { revision, state, recovery, snapshot, owner } = item;
  const ready = recovery.status === 'measured' && !recovery.report.breached;
  const actions = inline();
  if (state === 'open') actions.append(button('认领处置', () =>
    action('incident', { action: 'claim', revision }, '认领事件 #' + revision, '责任人将记录为 ' + user.username + '。', false), 'primary'));
  if (state === 'claimed' && owner === user.username) actions.append(button('确认恢复', () =>
    action('incident', { action: 'resolve', revision }, '确认稳定版已恢复', '系统将再次核验回滚后的稳定版样本，关单不会解锁原候选版本。'), 'primary', !ready));
  const badge = { open: '待认领', claimed: '处理中', resolved: '已恢复' }[state];
  return panel(div('heading', inline(title('#' + revision + (item.action === 'auto_rollback' ? '　自动回滚' : '　人工回滚')),
    tag(badge, state === 'resolved' ? 'teal' : 'amber')), actions),
    sub([fmt(item.at), snapshot.canaryVersion, owner ? '责任人 ' + owner : '', item.reason === 'SAFETY_BREACH' ? '指标超限' : item.reason].filter(Boolean).join(' · ')),
    safetyStats(snapshot.safety, snapshot),
    div('inline', '稳定版恢复核验', safetyNote(recovery, snapshot)),
    item.resolution ? sub(fmt(item.resolved_ms) + ' · ' + item.resolution) : sub('需要回滚后近 5 分钟的真实稳定版样本全部满足阈值才可关单。'),
    el('details', '', el('summary', '', '回滚时的候选版样本 · ' + snapshot.safety.traces.length + ' 条'), ...detailRows(snapshot.safety.traces)));
}
function incidents() {
  const { incidents: entries, recent, pending, review } = data;
  return [
    div('stats', stat('待认领', entries.filter(i => i.state === 'open').length, '回滚事件'),
      stat('处理中', entries.filter(i => i.state === 'claimed').length, '等待稳定版核验'),
      stat('待标注', pending, '全部复核队列'), stat('已验证回归', review.verified, '共 ' + review.regression + ' 条回归用例')),
    ...(entries.length ? entries.map(incidentCard) : [panel(title('暂无回滚事件'), sub('自动熔断和人工回滚会在这里建立处置记录。'))]),
    panel(div('heading', title('最近的执行记录'), link('独立盲审 →', '/review')), ...detailRows(recent),
      recent.length ? null : sub('暂无运行时任务。模拟获客批次可从获客运营查看。')),
  ];
}

$('actionForm').onsubmit = event => {
  event.preventDefault();
  if ($('confirm').disabled) return;
  const { path, payload, needReason } = pendingAction;
  $('confirm').disabled = true;
  run(async () => {
    await request('/admin/ops/' + path, { ...payload, ...(needReason ? { reason: $('reason').value } : {}) });
    $('action').close();
    await refresh();
  }).finally(() => { $('confirm').disabled = false; });
};
$('cancel').onclick = () => $('action').close();
$('close').onclick = () => $('detail').close();
$('detail').addEventListener('close',()=>{
  if(location.hash==='#traces' && new URLSearchParams(location.search).has('trace')){
    const url=new URL(location.href);
    for(const key of ['trace','event','node']) url.searchParams.delete(key);
    history.replaceState(null,'',url);
  }
});
$('login').onsubmit = event => {
  event.preventDefault();
  run(() => login({ username: $('username').value, password: $('password').value }));
};
$('logout').onclick = () => run(async () => { try { await request('/auth/logout', {}); } finally { reset(); } });
$('refresh').onclick = () => run(refresh);
window.addEventListener('hashchange', render);
window.addEventListener('storage', e => { if (!e.key || e.key === tokenKey) location.reload(); });
setInterval(() => {
  if (data && !document.hidden && !$('detail').open && !$('action').open && !['campaign','pilot','compare','traces'].includes(current())) run(refresh);
}, 60000);
run(async () => {
  const health = await request('/health');
  configureDemoLogin(health.authMode, credentials => run(() => login(credentials)));
  if (token) await enter();
  else $('auth').hidden = false;
});
