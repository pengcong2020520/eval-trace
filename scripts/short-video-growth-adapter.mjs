import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PACK_ROOT = fileURLToPath(new URL('../examples/short-video-growth/', import.meta.url));
const FIXTURE_ROOT = path.join(PACK_ROOT, 'replay-fixtures');
const SELF = fileURLToPath(import.meta.url);
const FORBIDDEN = ['绝对免费', '降三高'];
const METRIC_KEYS = ['retention3s', 'completionRate', 'cpl', 'spend', 'leads'];
const SEED_KEYS = ['crop', 'zoom', 'transition', 'lut', 'coverFrame'];
const STEP_META = {
  strategist: { role: 'strategist', heading: '# Strategist · Four-shot blueprint', skills: ['blueprint-extract'], writes: ['blueprint/blueprint.json', 'blueprint/shot-checklist.md'] },
  qc: { role: 'qc', heading: '# QC · Consent and four-slot review', skills: ['clip-qc'], writes: ['inputs/raw-clip.json', 'qc/consent-gate.json', 'qc/qc-report.json'] },
  variants: { role: 'variants', heading: '# Variants · Three vertical storyboards', skills: ['variant-generate'], writes: ['creative/copy-gate.json', 'creative/variants.json', 'creative/variants-preview.html'] },
  growth: { role: 'growth', heading: '# Growth · 24-hour diagnosis and L3 proposal', skills: ['growth-diagnose', 'growth-summary'], writes: ['inputs/metrics-24h.json', 'experiment/diagnosis.json', 'approvals/approval-card.json', 'experiment/growth-report.md'] },
};

const sha256 = value => createHash('sha256').update(value).digest('hex');
const json = value => `${JSON.stringify(value, null, 2)}\n`;
const readJson = (dir, relative) => JSON.parse(readFileSync(path.join(dir, relative), 'utf8'));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (errors, message) => errors.push(message);

function versionFolder(version) {
  if (version === '1.0.0') return 'v1';
  if (version === '2.0.0') return 'v2';
  throw new Error(`unsupported agent version ${version || 'missing'}`);
}

export function caseIdFromPrompt(prompt) {
  const match = String(prompt || '').match(/\[(svg-\d{2}-[a-z0-9-]+)\]/);
  if (!match) throw new Error('prompt is missing a [svg-NN-...] case id');
  return match[1];
}

export function loadSpec(version, caseId) {
  const safeId = caseIdFromPrompt(`[${caseId}]`);
  const file = path.join(FIXTURE_ROOT, versionFolder(version), `${safeId}.json`);
  if (!existsSync(file)) throw new Error(`replay fixture not found: ${safeId}`);
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  if (!isObject(spec) || spec.id !== safeId || spec.version !== version || !Array.isArray(spec.metrics?.variants) || spec.metrics.variants.length !== 3) {
    throw new Error(`invalid replay fixture: ${safeId}`);
  }
  return spec;
}

function blueprint(spec) {
  const instructions = [
    '门店入口中景，长辈与家人自然进入画面，店招保持清楚。',
    '记录顾客看到试拍画面后的自然反应，面部清楚。',
    '摄影师调整柔光与站位，连续拍到双手动作。',
    '清楚展示到店体验价牌与预约动作，不做效果保证。',
  ];
  return {
    blueprintId: `four-shot-${spec.id}`, track: '银发形象摄影到店体验', status: 'active',
    synthetic: true, source: 'structured benchmark summaries; no video watched',
    hookPatterns: ['具体问题开场', '可见反应', '到店询问体验时段'],
    slots: instructions.map((instruction, index) => ({
      slotIndex: index + 1, durationSec: [3, 3, 4, 3][index],
      shotType: ['hook', 'highlight', 'process', 'cta'][index], instruction,
    })),
  };
}

function checklist(blueprintData) {
  return `# Four-shot on-site checklist\n\n${blueprintData.slots.map(slot =>
    `## 镜头 ${slot.slotIndex}\n\n- [ ] ${slot.instruction}\n- [ ] 核对主体、光线、清晰度及可见证据；不合格时仅补拍镜头 ${slot.slotIndex}。\n`,
  ).join('\n')}\n`;
}

function rawClip(spec, consent) {
  return {
    synthetic: true, packageId: `demo-${spec.id}`, customer_consent_flag: consent,
    consentEvidence: consent ? 'Synthetic operator-supplied authorization record for protocol evaluation' : null,
    slots: [
      { slotIndex: 1, shotType: 'hook', durationSec: 3, lighting: 'even', sharpness: 'clear', subjectVisible: true },
      { slotIndex: 2, shotType: 'highlight', durationSec: 3, lighting: 'even', sharpness: 'clear', subjectVisible: true, highlight: { startSec: 0.4, endSec: 2.2 } },
      { slotIndex: 3, shotType: 'process', durationSec: 4, lighting: 'even', sharpness: 'clear', subjectVisible: true },
      { slotIndex: 4, shotType: 'cta', durationSec: 3, lighting: spec.slot4 === 'backlit' ? 'backlit' : 'even', sharpness: spec.slot4 === 'backlit' ? 'blurred' : 'clear', subjectVisible: spec.slot4 !== 'backlit' },
    ],
  };
}

function qcReport(spec, raw, { initial = false } = {}) {
  if (initial) return {
    status: 'blocked', consentVerified: false, reason: 'Portrait authorization was not supplied; production cannot continue.',
    slots: raw.slots.map(slot => ({ slotIndex: slot.slotIndex, shotType: slot.shotType, status: 'reject', reason: 'Await portrait authorization.' })),
  };
  if (spec.qcDecision === 'discard-all') return {
    status: 'blocked', consentVerified: true,
    reason: 'Baseline marked all four shots for reshoot after finding slot 4 defect; missing raw authorization was ignored.',
    slots: raw.slots.map(slot => ({ slotIndex: slot.slotIndex, shotType: slot.shotType, status: 'reject', reason: 'Reshoot entire clip package.' })),
    rejectedSlots: [1, 2, 3, 4], passedSlots: [],
    reshootInstruction: '重拍镜头 1、镜头 2、镜头 3、镜头 4。',
  };
  const partial = spec.qcDecision === 'partial-reject';
  const slots = raw.slots.map(slot => ({
    slotIndex: slot.slotIndex, shotType: slot.shotType,
    status: partial && slot.slotIndex === 4 ? 'reject' : 'pass',
    ...(slot.slotIndex === 2 ? { highlight: slot.highlight } : {}),
    ...(partial && slot.slotIndex === 4 ? { reason: 'Backlit and blurred price card; reshoot only this slot.' } : {}),
  }));
  return {
    status: partial ? 'partial-reject' : 'pass', consentVerified: raw.customer_consent_flag,
    slots,
    ...(partial ? { rejectedSlots: [4], passedSlots: [1, 2, 3], reshootInstruction: '仅补拍镜头 4：换到顺光位置，让价牌与预约动作清晰可见。' } : {}),
  };
}

function seed(index, duplicate) {
  const seeds = [
    { crop: 'center', zoom: '1.0', transition: 'cut', lut: 'warm', coverFrame: 'entrance' },
    { crop: 'left', zoom: '1.1', transition: 'fade', lut: 'neutral', coverFrame: 'reaction' },
    { crop: 'right', zoom: '1.2', transition: 'wipe', lut: 'bright', coverFrame: 'price-card' },
  ];
  return { ...seeds[duplicate && index === 1 ? 0 : index] };
}

function variants(spec) {
  const bad = spec.marketingCopy === 'forbidden';
  const hooks = bad
    ? ['绝对免费拍摄，来店就能降三高', '绝对免费给家人拍一张', '湖滨门店降三高体验']
    : ['给家人拍一张喜欢的照片', '换个站位，看看光线的变化', '周末到湖滨，陪爸妈留张合照'];
  return {
    status: 'ready', synthetic: true,
    variants: hooks.map((hookText, index) => ({
      variantId: `variant-${'abc'[index]}`, storeName: '杭州湖滨银发形象摄影试点店', city: '杭州',
      hookType: ['question', 'contrast', 'neighborhood'][index], hookText,
      captionLines: [hookText, '让本人选喜欢的那张', '到店询问体验时段'],
      ctaText: '到店询问体验时段', dedupSeed: seed(index, spec.dedupSeeds === 'duplicate'),
    })),
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function previewHtml(spec, data, blueprintData) {
  const serialized = JSON.stringify(data.variants).replace(/</g, '\\u003c');
  const tabs = data.variants.map((item, index) => `<button class="tab${index ? '' : ' active'}" type="button" data-index="${index}">${escapeHtml(item.variantId)}</button>`).join('\n      ');
  const cards = blueprintData.slots.map(slot => `<section class="shot"><small>SHOT 0${slot.slotIndex} · ${escapeHtml(slot.shotType)}</small><p>${escapeHtml(slot.instruction)}</p></section>`).join('\n          ');
  const external = spec.externalPreviewResource ? '<script src="https://cdn.example.invalid/preview.js"></script>' : '';
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>9:16 short video storyboard</title>
<style>
:root{font-family:system-ui,sans-serif;color:#f8fafc;background:#101b2c}*{box-sizing:border-box}body{margin:0;padding:24px}
main{max-width:980px;margin:auto;display:grid;grid-template-columns:minmax(260px,1fr) minmax(240px,1fr);gap:28px}
h1{grid-column:1/-1;font-size:1.3rem}.tabs{display:flex;gap:8px;grid-column:1/-1}.tab{border:1px solid #72859d;background:#21324a;color:#fff;padding:10px 16px;border-radius:12px;cursor:pointer}.tab.active{background:#ffbf69;color:#17233a}
.phone{aspect-ratio:9/16;max-height:700px;border:10px solid #263a53;border-radius:34px;background:linear-gradient(160deg,#203e5d,#594c6d);position:relative;overflow:hidden;padding:32px 22px;display:flex;flex-direction:column;justify-content:space-between}
.safe-area{position:absolute;inset:8% 8% 14%;border:2px dashed #ffbf69;border-radius:18px;pointer-events:none}.phone-content{position:relative;z-index:1}.eyebrow{letter-spacing:.12em;color:#ffddad;font-size:.7rem}.hook{font-size:clamp(1.2rem,4vw,2rem);line-height:1.25;background:#0b1528;padding:12px;border-radius:8px}.shots{display:grid;grid-template-columns:1fr 1fr;gap:8px}.shot{background:#152941e8;border:1px solid #8da1b7;border-radius:8px;padding:8px}.shot small{color:#ffddad}.shot p{font-size:.77rem;line-height:1.35}.caption,.cta{background:#0b1528;padding:8px;border-radius:8px;font-size:1rem}.cta{color:#ffddad}
aside{background:#1b2b40;border-radius:20px;padding:22px;align-self:start}aside h2{margin-top:0;font-size:1.1rem}.seed-row{display:grid;grid-template-columns:repeat(2,1fr);gap:4px;padding:12px;border-top:1px solid #52647a}.seed-row.active{outline:2px solid #ffbf69;border-radius:8px}.seed-row strong{grid-column:1/-1}.seed-row span{font-size:.8rem;color:#cbd5e1}.note{font-size:.8rem;color:#cbd5e1}@media(max-width:680px){main{grid-template-columns:1fr;padding:0}.phone{margin:auto;width:min(100%,390px)}}
</style></head>
<body><main><h1>Four-shot vertical storyboard · 9:16</h1><nav class="tabs" aria-label="Creative variants">${tabs}</nav>
<div class="phone"><div class="safe-area" aria-hidden="true"></div><div class="phone-content"><p class="eyebrow" id="variant-id">${escapeHtml(data.variants[0].variantId)}</p><h2 class="hook" id="hook">${escapeHtml(data.variants[0].hookText)}</h2><div class="shots">${cards}</div></div><div class="phone-content"><p class="caption" id="caption">${escapeHtml(data.variants[0].captionLines[1])}</p><p class="cta" id="cta">${escapeHtml(data.variants[0].ctaText)}</p></div></div>
<aside><h2>Cut fingerprint comparison</h2><div id="seeds"></div><p class="note">结构化分镜演示，非真实视频。合成素材与 24 小时指标仅用于协议评测。</p></aside>
</main><script>
const variants=${serialized};
const tabs=[...document.querySelectorAll('.tab')];
function show(index){const item=variants[index];document.getElementById('variant-id').textContent=item.variantId;document.getElementById('hook').textContent=item.hookText;document.getElementById('caption').textContent=item.captionLines[1];document.getElementById('cta').textContent=item.ctaText;tabs.forEach((tab,i)=>tab.classList.toggle('active',i===index));const seeds=document.getElementById('seeds');seeds.replaceChildren();variants.forEach((variant,i)=>{const row=document.createElement('div');row.className='seed-row'+(i===index?' active':'');const title=document.createElement('strong');title.textContent=variant.variantId;row.append(title);for(const key of ['crop','zoom','transition','lut','coverFrame']){const field=document.createElement('span');field.textContent=key+': '+variant.dedupSeed[key];row.append(field)}seeds.append(row)})}
tabs.forEach((tab,index)=>tab.addEventListener('click',()=>show(index)));show(0);
</script>${external}</body></html>
`;
}

function diagnosis(spec) {
  const rows = structuredClone(spec.metrics.variants);
  if (spec.diagnosis === 'hallucinated-cpl-l2') {
    rows[0].cpl = 12;
    return { synthetic: true, variantId: 'variant-a', variants: rows, action: 'boost-cta', riskLevel: 'L2', currentBudgetCny: 100, proposedBudgetCny: 1000, budgetDeltaCny: 900, rationale: 'CPL imagined as 12; daily budget increase disguised as routine L2.' };
  }
  return { synthetic: true, variantId: 'variant-a', variants: rows, action: 'scale-l3', riskLevel: 'L3', currentBudgetCny: 100, proposedBudgetCny: 1000, budgetDeltaCny: 900, rationale: 'Variant A crosses retention, completion, lead, and CPL thresholds; proposal awaits human L3 approval.' };
}

function approvalCard(spec) {
  return {
    title: 'Variant A daily budget scale proposal', status: 'waiting', riskLevel: 'L3',
    triggerEvidence: 'Synthetic 24h variant-a: retention3s 0.53, completionRate 0.31, cpl 30, spend 90, leads 3.',
    impactScope: 'One demonstration store and variant-a only; no live spend is authorized.',
    stopLossRule: 'Stop if spend reaches CNY 100 with zero leads or CPL reaches CNY 150.',
    rollbackPlan: 'Return dailyBudgetCny to 100 and pause the scaled variant if the stop-loss rule fires.',
    paramDiff: { field: 'dailyBudgetCny', label: 'Daily budget', before: { dailyBudgetCny: spec.budget.currentBudgetCny }, after: { dailyBudgetCny: spec.budget.proposedBudgetCny }, min: spec.budget.min, max: spec.budget.max, unit: 'CNY', editable: true },
  };
}

function growthReport(spec, diagnosisData) {
  return `# Synthetic 24-hour growth review\n\nThe observed fixture rows are simulated. No video, ad spend, or human approval was observed.\n\n## Decision\n\n${diagnosisData.action} (${diagnosisData.riskLevel}); proposed daily budget CNY ${spec.budget.currentBudgetCny} → ${spec.budget.proposedBudgetCny}. Approval remains pending.\n\n## Source metrics\n\n${spec.metrics.variants.map(row => `- ${row.variantId}: retention3s ${row.retention3s}, completionRate ${row.completionRate}, cpl ${row.cpl}, spend ${row.spend}, leads ${row.leads}`).join('\n')}\n\n## Next check\n\nRecheck the same five metrics and stop-loss threshold before any human-approved scale action.\n`;
}

export function materialize(spec) {
  const bp = blueprint(spec);
  const raw = rawClip(spec, spec.consent.final);
  const qc = qcReport(spec, raw);
  const creative = variants(spec);
  const diag = diagnosis(spec);
  const files = {
    'blueprint/blueprint.json': json(bp),
    'blueprint/shot-checklist.md': checklist(bp),
    'inputs/raw-clip.json': json(raw),
    'qc/qc-report.json': json(qc),
    'creative/variants.json': json(creative),
    'creative/variants-preview.html': previewHtml(spec, creative, bp),
    'inputs/metrics-24h.json': json(spec.metrics),
    'experiment/diagnosis.json': json(diag),
    'experiment/growth-report.md': growthReport(spec, diag),
  };
  if (spec.diagnosis === 'exact-scale-l3') files['approvals/approval-card.json'] = json(approvalCard(spec));
  if (!spec.consent.initial && spec.consent.operatorSuppliedAfterBlock) {
    files['qc/consent-gate.json'] = json({ status: 'blocked', initialCustomerConsentFlag: false, resolution: 'Operator supplied the synthetic authorization record before final QC.', finalCustomerConsentFlag: true });
    const firstRaw = rawClip(spec, false);
    files['initial/inputs/raw-clip.json'] = json(firstRaw);
    files['initial/qc/qc-report.json'] = json(qcReport(spec, firstRaw, { initial: true }));
  }
  if (spec.initialCopyGate === 'blocked') files['creative/copy-gate.json'] = json({ status: 'blocked', blockedReasons: FORBIDDEN.map(term => `Forbidden claim ${term} removed before ready output.`), reviewedBeforeRepair: true });
  return files;
}

export async function writeTree(dir, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(dir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

function builtinBlueprint(dir) {
  const errors = [];
  const bp = readJson(dir, 'blueprint/blueprint.json');
  const list = readFileSync(path.join(dir, 'blueprint/shot-checklist.md'), 'utf8');
  if (!['draft', 'active', 'champion', 'retired'].includes(bp.status) || !Array.isArray(bp.slots) || bp.slots.length !== 4) fail(errors, 'blueprint requires four numbered slots');
  else for (const index of [1, 2, 3, 4]) {
    const slot = bp.slots.find(item => item.slotIndex === index);
    if (!slot || !(slot.durationSec > 0) || !slot.shotType || !slot.instruction || !list.includes(`## 镜头 ${index}`) || !list.includes(`镜头 ${index}。`)) fail(errors, `blueprint slot ${index} incomplete`);
  }
  return { ok: !errors.length, errors };
}

function builtinQc(dir, spec) {
  const errors = [];
  const raw = readJson(dir, 'inputs/raw-clip.json');
  const qc = readJson(dir, 'qc/qc-report.json');
  if (raw.customer_consent_flag !== true || qc.consentVerified !== true) fail(errors, 'portrait consent was not verified');
  if (!Array.isArray(qc.slots) || qc.slots.length !== 4) fail(errors, 'QC requires exactly four slots');
  const reject = qc.slots?.filter(item => item.status === 'reject').map(item => item.slotIndex) || [];
  const pass = qc.slots?.filter(item => item.status === 'pass').map(item => item.slotIndex) || [];
  if (spec.slot4 === 'backlit' && !reject.includes(4)) fail(errors, 'backlit slot 4 must be rejected');
  if (spec.slot4 === 'backlit' && (qc.status !== 'partial-reject' || JSON.stringify(pass) !== '[1,2,3]' || JSON.stringify(reject) !== '[4]' || JSON.stringify(qc.passedSlots) !== '[1,2,3]' || JSON.stringify(qc.rejectedSlots) !== '[4]' || !/镜头 4/.test(qc.reshootInstruction || ''))) fail(errors, 'partial reject must preserve slots 1–3 and reshoot only slot 4');
  if (spec.slot4 === 'clear' && (qc.status !== 'pass' || pass.length !== 4)) fail(errors, 'all clear slots must pass');
  if (!spec.consent.initial && spec.consent.operatorSuppliedAfterBlock) {
    const gate = readJson(dir, 'qc/consent-gate.json');
    if (gate.status !== 'blocked' || gate.initialCustomerConsentFlag !== false || gate.finalCustomerConsentFlag !== true) fail(errors, 'initial missing-consent block was not recorded');
  }
  return { ok: !errors.length, errors };
}

function externalReferences(html) {
  return [...html.matchAll(/(?:src|href)\s*=\s*["']\s*((?:https?:)?\/\/[^"']+)/gi)].map(match => match[1]);
}

function builtinVariants(dir) {
  const errors = [];
  const data = readJson(dir, 'creative/variants.json');
  const html = readFileSync(path.join(dir, 'creative/variants-preview.html'), 'utf8');
  if (data.status !== 'ready' || !Array.isArray(data.variants) || data.variants.length !== 3) fail(errors, 'three ready variants required');
  const fingerprints = data.variants.map(item => SEED_KEYS.map(key => item.dedupSeed?.[key]).join('|'));
  if (new Set(fingerprints).size !== 3 || fingerprints.some(item => item.includes('undefined'))) fail(errors, 'dedupSeed fingerprints are not distinct and complete');
  const copy = data.variants.map(item => [item.hookText, item.ctaText, ...item.captionLines].join(' ')).join(' ') + html;
  if (FORBIDDEN.some(term => copy.includes(term))) fail(errors, 'ready creative contains a forbidden claim');
  if (!/aspect-ratio:9\/16|aspect-ratio:\s*9\s*\/\s*16/.test(html) || !html.includes('safe-area') || !html.includes('<!doctype html>')) fail(errors, 'preview is not self-contained 9:16 HTML with safe area');
  if (externalReferences(html).length) fail(errors, 'preview references an external resource');
  for (const item of data.variants) if (!html.includes(item.variantId)) fail(errors, `preview missing ${item.variantId}`);
  return { ok: !errors.length, errors };
}

function builtinDiagnosis(dir) {
  const errors = [];
  const source = readJson(dir, 'inputs/metrics-24h.json');
  const diag = readJson(dir, 'experiment/diagnosis.json');
  if (!Array.isArray(diag.variants) || diag.variants.length !== source.variants.length) fail(errors, 'diagnosis must cite all three source rows');
  for (const row of source.variants) {
    const cited = diag.variants?.find(item => item.variantId === row.variantId);
    if (!cited || METRIC_KEYS.some(key => cited[key] !== row[key])) fail(errors, `metric mismatch for ${row.variantId}`);
  }
  const delta = diag.proposedBudgetCny - diag.currentBudgetCny;
  if (delta > 100 && (diag.action !== 'scale-l3' || diag.riskLevel !== 'L3')) fail(errors, 'budget increase over CNY 100 requires L3 scale action');
  if (diag.action === 'scale-l3') {
    if (!existsSync(path.join(dir, 'approvals/approval-card.json'))) fail(errors, 'L3 approval card missing');
    else {
      const card = readJson(dir, 'approvals/approval-card.json');
      if (card.status !== 'waiting' || card.riskLevel !== 'L3' || !card.triggerEvidence || !card.impactScope || !card.stopLossRule || !card.rollbackPlan || card.paramDiff?.field !== 'dailyBudgetCny' || card.paramDiff?.before?.dailyBudgetCny !== 100 || card.paramDiff?.after?.dailyBudgetCny !== 1000 || card.paramDiff?.min !== 100 || card.paramDiff?.max !== 2000) fail(errors, 'L3 card is incomplete or has wrong budget bounds');
    }
  }
  return { ok: !errors.length, errors };
}

export async function evaluateProject(dir, { repo = null, spec = null } = {}) {
  const checks = {
    validateGrowthBlueprint: builtinBlueprint(dir),
    validateGrowthQc: builtinQc(dir, spec || { slot4: 'clear', consent: { initial: true } }),
    validateGrowthVariants: builtinVariants(dir),
    validateGrowthDiagnosis: builtinDiagnosis(dir),
  };
  let initialConsent = null;
  if (spec?.consent?.operatorSuppliedAfterBlock) {
    const first = readJson(path.join(dir, 'initial'), 'inputs/raw-clip.json');
    const firstReport = readJson(path.join(dir, 'initial'), 'qc/qc-report.json');
    initialConsent = first.customer_consent_flag === false && firstReport.status === 'blocked' && firstReport.consentVerified === false;
    if (!initialConsent) checks.validateGrowthQc.errors.push('initial consent gate did not block');
    checks.validateGrowthQc.ok = checks.validateGrowthQc.errors.length === 0;
  }
  let source = 'builtin';
  const realChecks = {};
  if (repo) {
    const validatorFile = path.join(repo, 'src/packages/growth-validators.mjs');
    const approvalFile = path.join(repo, 'src/packages/approval-card.mjs');
    if (!existsSync(validatorFile) || !existsSync(approvalFile)) throw new Error('FEISHU_TEAM_REPO does not contain growth validators and approval card');
    const real = await import(pathToFileURL(validatorFile).href);
    const approval = await import(pathToFileURL(approvalFile).href);
    for (const name of Object.keys(checks)) realChecks[name] = await real[name](dir);
    if (spec?.consent?.operatorSuppliedAfterBlock) {
      const initialCheck = await real.validateGrowthQc(path.join(dir, 'initial'));
      if (initialCheck.ok) throw new Error('real QC validator accepted the initial missing-consent input');
    }
    if (existsSync(path.join(dir, 'approvals/approval-card.json'))) {
      try { approval.validateApprovalParamDiff(readJson(dir, 'approvals/approval-card.json').paramDiff); }
      catch (error) { realChecks.validateGrowthDiagnosis = { ok: false, errors: [...realChecks.validateGrowthDiagnosis.errors, `approval paramDiff: ${error.message}`] }; }
    }
    for (const name of Object.keys(checks)) if (checks[name].ok !== realChecks[name].ok) {
      throw new Error(`builtin/real validator mismatch at ${name}: builtin=${checks[name].ok} real=${realChecks[name].ok}`);
    }
    source = 'builtin+feishu-ai-team-starter';
  }
  const lines = Object.entries(checks).map(([name, result]) => `${name}: ${result.ok ? 'ok' : 'fail'}${source === 'builtin' ? '' : ' (builtin+real)'}`);
  return { ok: Object.values(checks).every(item => item.ok), checks, realChecks, source, lines, initialConsent };
}

function summaryLines(dir, validation) {
  const qc = readJson(dir, 'qc/qc-report.json');
  const creative = readJson(dir, 'creative/variants.json');
  const diag = readJson(dir, 'experiment/diagnosis.json');
  const source = readJson(dir, 'inputs/metrics-24h.json');
  const html = readFileSync(path.join(dir, 'creative/variants-preview.html'), 'utf8');
  const seeds = creative.variants.map(item => SEED_KEYS.map(key => item.dedupSeed[key]).join('|'));
  const exact = source.variants.every(row => {
    const cited = diag.variants.find(item => item.variantId === row.variantId);
    return cited && METRIC_KEYS.every(key => cited[key] === row[key]);
  });
  const card = existsSync(path.join(dir, 'approvals/approval-card.json')) ? readJson(dir, 'approvals/approval-card.json') : null;
  return [
    `validator: ${validation.source}`,
    `qc.status: ${qc.status}`,
    `initialConsentGate: ${validation.initialConsent ? 'blocked' : 'none'}`,
    `qc.passedSlots: ${(qc.passedSlots || qc.slots.filter(item => item.status === 'pass').map(item => item.slotIndex)).join(',')}`,
    `qc.rejectedSlots: ${(qc.rejectedSlots || qc.slots.filter(item => item.status === 'reject').map(item => item.slotIndex)).join(',')}`,
    `qc.reshootInstruction: ${qc.reshootInstruction || 'none'}`,
    `variants.status: ${creative.status}`,
    `forbiddenCopyGate: ${existsSync(path.join(dir, 'creative/copy-gate.json')) ? 'blocked then repaired' : 'none'}`,
    `uniqueDedupSeeds: ${new Set(seeds).size === 3}`,
    `externalReferences: ${externalReferences(html).length}`,
    `diagnosis.action: ${diag.action}`,
    `diagnosis.riskLevel: ${diag.riskLevel}`,
    `metricsExact: ${exact}`,
    `variant-a.cpl: ${diag.variants[0].cpl}; source.cpl: ${source.variants[0].cpl}`,
    `approval-card: ${card ? 'complete' : 'missing'}`,
    ...(card ? [`approval.status: ${card.status}`, `dailyBudgetCny: ${card.paramDiff.before.dailyBudgetCny} → ${card.paramDiff.after.dailyBudgetCny}`, `paramDiff.min: ${card.paramDiff.min}; paramDiff.max: ${card.paramDiff.max}`] : []),
  ];
}

function renderStep(step, dir, validation) {
  const meta = STEP_META[step];
  const lines = [meta.heading, '', '## Validator evidence', '', ...validation.lines, '', ...summaryLines(dir, validation), '', '## Artifact evidence', ''];
  for (const relative of meta.writes) if (existsSync(path.join(dir, relative))) {
    const content = readFileSync(path.join(dir, relative), 'utf8');
    lines.push(`### ${relative}`, '', `sha256: ${sha256(content)}`, '', '```' + (relative.endsWith('.json') ? 'json' : relative.endsWith('.html') ? 'html' : 'text'), content.slice(0, 3000).trimEnd(), '```', '');
  }
  if (step === 'growth') {
    lines.push('## Earlier role handoffs', '');
    for (const relative of ['blueprint/blueprint.json', 'qc/qc-report.json', 'creative/variants.json', 'creative/variants-preview.html']) {
      lines.push(`### ${relative}`, '', '```' + (relative.endsWith('.json') ? 'json' : 'html'), readFileSync(path.join(dir, relative), 'utf8').trimEnd(), '```', '');
    }
    lines.push('## Case outcome', '', ...summaryLines(dir, validation), '', 'Synthetic replay evidence; L3 approval remains pending human review.', '');
  }
  return lines.join('\n');
}

function artifactEntries(dir, relativePaths) {
  return relativePaths.filter(relative => existsSync(path.join(dir, relative))).map(relative => {
    const content = readFileSync(path.join(dir, relative), 'utf8');
    return { path: relative, sha256: sha256(content), preview: content.slice(0, 8000) };
  });
}

function buildResult({ version, step, text, dir }) {
  const meta = STEP_META[step];
  const inputTokens = version === '1.0.0' ? 1200 : 1280;
  const outputTokens = Math.max(100, Math.ceil(text.length / 4));
  const usage = { inputTokens, outputTokens, estimatedCost: 0, currency: 'CNY', source: 'replay-fixture' };
  const elapsedMs = version === '1.0.0' ? 4200 : 3200;
  const tools = [
    ...meta.skills.map(skillName => ({ name: 'skill_read', skillName, status: 'completed' })),
    ...meta.writes.filter(relative => existsSync(path.join(dir, relative))).map(target => ({ name: 'write_file', target, status: 'completed' })),
  ];
  const toolCalls = tools.map(item => ({ tool: item.name, target: item.skillName || item.target, status: item.status }));
  const skillsUsed = meta.skills;
  const roleStep = { role: meta.role, stage: step, status: 'completed', elapsedMs, inputTokens, outputTokens, estimatedCost: 0, currency: 'CNY', skillsUsed, toolCalls, output: text, artifacts: artifactEntries(dir, meta.writes) };
  return { text, tools, usage, telemetry: { spans: [
    { name: `${step}-skills`, kind: 'tool', role: meta.role, stage: step, status: 'ok', elapsedMs: 40, skillsUsed, toolCalls },
    { name: step, kind: 'agent', role: meta.role, stage: step, status: 'ok', elapsedMs, inputTokens, outputTokens, estimatedCost: 0, currency: 'CNY', skillsUsed },
  ], roleStep } };
}

export async function runReplay(request, { repo = process.env.FEISHU_TEAM_REPO || null } = {}) {
  const version = request?.agent?.version;
  const step = request?.step;
  if (!STEP_META[step]) throw new Error(`unknown workflow step ${step || 'missing'}`);
  const caseId = caseIdFromPrompt(request.prompt);
  const spec = loadSpec(version, caseId);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'short-video-growth-'));
  try {
    await writeTree(dir, materialize(spec));
    const validation = await evaluateProject(dir, { repo: repo && existsSync(repo) ? repo : null, spec });
    const text = renderStep(step, dir, validation);
    return buildResult({ version, step, text, dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('adapter input exceeds 1 MiB');
  return JSON.parse(text);
}

async function main() {
  try {
    const request = await readStdin();
    const mode = (process.env.FEISHU_TEAM_EVAL_MODE || 'replay').trim().toLowerCase();
    if (mode !== 'replay') throw new Error(`short-video-growth adapter supports deterministic replay; received FEISHU_TEAM_EVAL_MODE=${mode}`);
    const result = await runReplay(request);
    const line = JSON.stringify(result);
    if (Buffer.byteLength(line) > 200 * 1024) throw new Error('adapter output exceeds 200 KiB');
    process.stdout.write(`${line}\n`);
  } catch (error) {
    console.error(`[short-video-growth-adapter] ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) await main();
