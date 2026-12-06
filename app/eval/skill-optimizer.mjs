import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { createApplication } from '../server/application.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { createNativeProvider } from '../runtime/native-provider.mjs';
import { createExternalAdapter } from '../runtime/external-adapter.mjs';
import { evaluateL1Assertions } from './l1-assertions.mjs';
import { validateDataset } from './dataset.mjs';
import { runEvaluation } from './runner.mjs';
import { endpoint, fail, finite, nonempty } from './validation.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const normalizeText = (value) => value.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const inside = (root, target) => target === root || target.startsWith(root + path.sep);

function canonicalTarget(target) {
  let parent = path.resolve(target);
  const missing = [];
  while (!existsSync(parent)) {
    missing.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  return path.resolve(realpathSync(parent), ...missing);
}

function caseInput(row) {
  const prompt = row?.input?.text ?? row?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim()) fail('EVAL_DATASET_INVALID', 'Every case needs a prompt');
  const attachments = row?.input?.attachments ?? row?.attachments ?? [];
  if (!Array.isArray(attachments)) fail('EVAL_DATASET_INVALID', 'Case attachments must be an array');
  const normalizedAttachments = attachments.map((attachment) => {
    if (typeof attachment?.path !== 'string' || typeof attachment.content !== 'string') {
      fail('EVAL_DATASET_INVALID', 'Every attachment needs a path and content');
    }
    return { path: attachment.path, content: normalizeText(attachment.content) };
  }).sort((a, b) => a.path.localeCompare(b.path) || a.content.localeCompare(b.content));
  return { prompt: normalizeText(prompt), attachments: normalizedAttachments };
}

/** Compare case identity and canonical prompt plus attachment contents before any trial. */
export function assertDisjointSplits(train, val, holdout) {
  const splits = { train, val, holdout };
  const seenIds = new Map();
  const seenInputs = new Map();
  const digests = {};
  for (const [name, cases] of Object.entries(splits)) {
    if (!Array.isArray(cases) || !cases.length) fail('EVAL_DATASET_EMPTY', `${name} must contain cases`);
    const rows = [];
    for (const row of cases) {
      if (typeof row?.id !== 'string' || !row.id.trim()) fail('EVAL_DATASET_INVALID', `${name} case needs an id`);
      const inputSha256 = sha(JSON.stringify(caseInput(row)));
      const previousId = seenIds.get(row.id);
      const previousInput = seenInputs.get(inputSha256);
      if (previousId || previousInput) {
        fail('DATA_LEAKAGE_DETECTED', `${name}:${row.id} overlaps ${previousId || previousInput}`);
      }
      seenIds.set(row.id, `${name}:${row.id}`);
      seenInputs.set(inputSha256, `${name}:${row.id}`);
      rows.push({ id: row.id, inputSha256 });
    }
    digests[name] = sha(JSON.stringify(rows.sort((a, b) => a.id.localeCompare(b.id))));
  }
  return digests;
}

function packSource(agentDir, skillId) {
  const root = realpathSync(path.resolve(nonempty(agentDir, 'agentDir')));
  const catalogue = loadVersionedCatalogue({ root });
  const variant = catalogue.variants[catalogue.stable];
  const skill = variant.skills.find((item) => item.id === skillId);
  if (!skill) fail('SKILL_NOT_FOUND', `Skill ${skillId} is absent from the stable Agent Pack`);
  let bundleFile = path.join(root, 'agent.json');
  if (!existsSync(bundleFile)) {
    const manifest = JSON.parse(readFileSync(path.join(root, 'catalogue.json'), 'utf8'));
    bundleFile = path.resolve(root, manifest.variants[catalogue.stable]);
  }
  const relativeSkill = path.relative(root, skill.path);
  const bundleDir = path.dirname(bundleFile);
  if (!inside(root, skill.path) || !inside(root, bundleDir) || !inside(bundleDir, skill.path)) fail('SKILL_PATH_INVALID');
  return { root, catalogue, variant, skill, relativeSkill, bundleDir, bundleFile };
}

async function writePackCopy(source, destination, skillText, nextVersion = null) {
  await cp(source.bundleDir, destination, { recursive: true, force: true });
  if (source.bundleDir === source.root) {
    await rm(path.join(destination, 'catalogue.json'), { force: true });
  }
  const relative = path.relative(source.bundleDir, source.skill.path);
  await writeFile(path.join(destination, relative), skillText);
  const copiedManifest = path.join(destination, path.basename(source.bundleFile));
  const manifestFile = path.join(destination, 'agent.json');
  const manifest = JSON.parse(await readFile(copiedManifest, 'utf8'));
  if (nextVersion) manifest.agent.version = nextVersion;
  if (copiedManifest !== manifestFile) await rm(copiedManifest, { force: true });
  await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  loadVersionedCatalogue({ root: destination });
}

function validateSkillText(text) {
  nonempty(text, 'candidate SKILL.md', 256 * 1024);
  if (text.includes('\0')) fail('SKILL_CANDIDATE_INVALID');
  for (const key of [process.env.AGENT_GATEWAY_KEY, process.env.EVAL_JUDGE_API_KEY]) {
    if (key && text.includes(key)) fail('SKILL_CANDIDATE_CONTAINS_CREDENTIAL');
  }
  return text;
}

function failureSummary(row, input) {
  const failures = row.l1Failures || [];
  return {
    caseId: row.id,
    input: { prompt: input.input?.text ?? input.prompt, revision: input.input?.revision ?? input.revision ?? '',
      attachments: input.input?.attachments ?? input.attachments ?? [] },
    codes: [...new Set([row.failureCode, ...failures.filter((item) => /^[A-Z][A-Z0-9_]+$/.test(item))].filter(Boolean))],
    missing: failures.filter((item) => /missing|required|< expected/i.test(item)),
    forbidden: failures.filter((item) => /forbidden|exclude|contains forbidden/i.test(item)),
    checks: (row.checks || []).filter((item) => item.pass === false).map((item) => ({ id: item.id, type: item.type, reason: item.reason })),
    judgeEvidenceQuotes: row.judgeEvidenceQuotes || [],
  };
}

function outputFromEvidence(evidence) {
  return (evidence.artifacts || []).map((artifact) => artifact.content).join('\n') || evidence.replyText || '';
}

async function runPackTrials({ packDir, cases, providerName }) {
  const catalogue = loadVersionedCatalogue({ root: packDir });
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-opt-trials-'));
  let provider;
  let app;
  try {
    if (providerName === 'replay') provider = createReplayProvider({ catalogue, agentDir: packDir });
    else if (providerName === 'native') {
      if (!process.env.AGENT_GATEWAY_URL || !process.env.AGENT_GATEWAY_KEY || !process.env.CODEX_MODEL) fail('EVAL_NATIVE_CONFIG_REQUIRED');
      provider = createNativeProvider({ dataDir, catalogue, upstreamBaseUrl: process.env.AGENT_GATEWAY_URL,
        gatewayApiKey: process.env.AGENT_GATEWAY_KEY, model: process.env.CODEX_MODEL,
        fastModel: process.env.CODEX_FAST_MODEL || null, pricing: nativePricing() });
    } else if (providerName === 'external') {
      provider = createExternalAdapter({ catalogue, url: process.env.EXTERNAL_AGENT_URL || null,
        command: process.env.EXTERNAL_AGENT_CMD || null });
    } else fail('EVAL_PROVIDER_INVALID');
    app = createApplication({ dataDir, provider, evaluationJobs: null });
    await app.listen(0);
    const result = await runEvaluation({ baseUrl: app.baseUrl, dataset: cases, mode: 'pack', variant: catalogue.stable });
    return { source: result.source, rows: result.results.map((item) => ({ id: item.id,
      l1: { pass: item.trials[0].pass, failures: item.trials[0].failures || [], checks: item.trials[0].checks || [] },
      output: item.trials[0].output || '', failureCode: item.trials[0].failureCode })) };
  } finally {
    if (app) await app.close(); else await provider?.close?.();
    await rm(dataDir, { recursive: true, force: true });
  }
}

function nativePricing() {
  const keys = ['MODEL_INPUT_COST_PER_MILLION', 'MODEL_CACHED_INPUT_COST_PER_MILLION', 'MODEL_OUTPUT_COST_PER_MILLION'];
  const values = keys.map((key) => process.env[key]);
  if (!values.some((value) => value !== undefined)) return null;
  if (values.some((value) => value === undefined || value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0)) {
    fail('EVAL_PRICING_INCOMPLETE');
  }
  return { inputPerMillion: Number(values[0]), cachedInputPerMillion: Number(values[1]),
    outputPerMillion: Number(values[2]), currency: process.env.MODEL_PRICING_CURRENCY || 'CNY' };
}

function normalizeCaseForEval(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const copy = { ...row };
  if (copy.securityAssertions === null) delete copy.securityAssertions;
  if (Array.isArray(copy.rubricIds) && copy.rubricIds.length === 0) delete copy.rubricIds;
  return copy;
}

/** Render the candidate in a disposable pack, then score every case as binary L1 x optional calibrated L2. */
export async function scoreSkillCandidate({ agentDir, skillId, skillText, cases, providerName = 'replay',
  trialRunner = runPackTrials, judge = null, rubric = null, calibration = null, baselineOutputs = null } = {}) {
  if (!Array.isArray(cases) || !cases.length) fail('EVAL_DATASET_EMPTY');
  if (judge && (!rubric || !calibration)) fail('OPTIMIZER_JUDGE_CONFIG_REQUIRED');
  const source = packSource(agentDir, skillId);
  validateSkillText(skillText);
  const preparedCases = cases.map(normalizeCaseForEval);
  const normalized = validateDataset(preparedCases);
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-opt-pack-'));
  const packDir = path.join(temporary, 'pack');
  try {
    await writePackCopy(source, packDir, skillText);
    const run = await trialRunner({ packDir, cases: preparedCases, providerName, skillId });
    if (!Array.isArray(run?.rows) || run.rows.length !== cases.length) fail('OPTIMIZER_TRIALS_INVALID');
    const byId = new Map(run.rows.map((item) => [item.id, item]));
    if (byId.size !== cases.length) fail('OPTIMIZER_TRIALS_INVALID');
    const rows = [];
    for (const scenario of normalized) {
      const trial = byId.get(scenario.id);
      if (!trial) fail('OPTIMIZER_TRIALS_INVALID');
      let l1;
      let output;
      if (trial.evidence) {
        l1 = evaluateL1Assertions(scenario.l1Assertions, { ...trial.evidence,
          attachments: scenario.attachments, prompt: scenario.prompt });
        output = outputFromEvidence(trial.evidence);
      } else if (trial.l1 && typeof trial.l1.pass === 'boolean') {
        l1 = trial.l1;
        output = trial.output;
      } else fail('OPTIMIZER_TRIALS_INVALID');
      if (typeof output !== 'string' || (l1.pass && !output.trim())) fail('OPTIMIZER_TRIALS_INVALID');
      let judgePass = null;
      let evidenceQuotes = [];
      if (l1.pass && judge) {
        const baselineRaw = baselineOutputs?.get(scenario.id);
        const baselineOutput = typeof baselineRaw === 'string' && baselineRaw.trim() ? baselineRaw : output;
        const verdict = await judge.evaluatePair({ input: scenario.prompt, candidateOutput: output,
          baselineOutput, rubric, calibration, admission: 'release' });
        judgePass = verdict?.pass === true;
        evidenceQuotes = verdict?.judgments?.flatMap((item) => item.candidate?.evidenceQuotes || []) || [];
      }
      rows.push({ id: scenario.id, pass: l1.pass && !trial.failureCode && (!judge || judgePass === true), l1Pass: l1.pass,
        l1Failures: l1.failures || [], checks: l1.checks || [], judgePass, judgeEvidenceQuotes: evidenceQuotes,
        failureCode: trial.failureCode || (!l1.pass ? 'L1_ASSERTION_FAILED' : judge && !judgePass ? 'L2_JUDGE_FAILED' : null),
        output, outputSha256: sha(output) });
    }
    return { score: rows.filter((row) => row.pass).length / rows.length, passed: rows.filter((row) => row.pass).length,
      total: rows.length, source: run.source || 'injected-trial-runner', rows };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** OpenAI-compatible proposer. Only train failures and passing train demonstrations enter its prompt. */
export function createHttpSkillProposer({ optimizerUrl, optimizerApiKey, optimizerModel, fetchImpl = globalThis.fetch } = {}) {
  const baseUrl = endpoint(optimizerUrl, 'optimizer URL');
  nonempty(optimizerApiKey, 'optimizer API key', 2000);
  nonempty(optimizerModel, 'optimizer model', 200);
  return async ({ currentSkill, failures, demos, round, count }) => {
    const request = { model: optimizerModel, temperature: 0.7, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: 'Improve the supplied SKILL.md using only the supplied training failures and demonstrations. Preserve the skill purpose. Return JSON {"candidates":[{"skillText":"complete SKILL.md"}]} with exactly the requested number of distinct candidates. Do not include markdown fences.' },
        { role: 'user', content: JSON.stringify({ currentSkill, failures, demos, round, count }) }] };
    const body = JSON.stringify(request);
    if (body.includes(optimizerApiKey)) fail('OPTIMIZER_INPUT_CONTAINS_CREDENTIAL');
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/chat/completions`, { method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${optimizerApiKey}` },
        body, signal: AbortSignal.timeout(120000) });
    } catch { fail('OPTIMIZER_PROPOSER_TRANSPORT_FAILED'); }
    if (!response.ok) { await response.body?.cancel(); fail('OPTIMIZER_PROPOSER_HTTP_FAILED', `HTTP ${response.status}`); }
    let data;
    try {
      const raw = await response.text();
      if (Buffer.byteLength(raw, 'utf8') > 2 * 1024 * 1024) fail('OPTIMIZER_PROPOSER_RESPONSE_INVALID');
      data = JSON.parse(raw);
    } catch (error) {
      if (error?.code) throw error;
      fail('OPTIMIZER_PROPOSER_RESPONSE_INVALID');
    }
    let payload;
    try { payload = JSON.parse(data.choices?.[0]?.message?.content); } catch { fail('OPTIMIZER_PROPOSER_RESPONSE_INVALID'); }
    if (!Array.isArray(payload?.candidates) || payload.candidates.length !== count) fail('OPTIMIZER_PROPOSER_RESPONSE_INVALID');
    const candidates = payload.candidates.map((item) => validateSkillText(item?.skillText));
    if (candidates.some((item) => item.includes(optimizerApiKey)) || new Set(candidates).size !== count) {
      fail('OPTIMIZER_PROPOSER_RESPONSE_INVALID');
    }
    return candidates;
  };
}

function patchLines(text) {
  const chunks = text.split('\n');
  if (text.endsWith('\n')) chunks.pop();
  return chunks.map((content, index) => ({ content, newline: index < chunks.length - 1 || text.endsWith('\n') }));
}

/** A single valid unified hunk with three context lines around the changed span. */
export function createSkillPatch(before, after, beforePath = 'a/SKILL.md', afterPath = 'b/SKILL.md') {
  if (before === after) return '';
  const old = patchLines(before), next = patchLines(after);
  const equal = (a, b) => a.content === b.content && a.newline === b.newline;
  let prefix = 0;
  while (prefix < old.length && prefix < next.length && equal(old[prefix], next[prefix])) prefix++;
  let suffix = 0;
  while (suffix < old.length - prefix && suffix < next.length - prefix
    && equal(old[old.length - 1 - suffix], next[next.length - 1 - suffix])) suffix++;
  const start = Math.max(0, prefix - 3);
  const oldEnd = Math.min(old.length, old.length - suffix + 3);
  const nextEnd = Math.min(next.length, next.length - suffix + 3);
  const lines = [`--- ${beforePath}`, `+++ ${afterPath}`, `@@ -${start + 1},${oldEnd - start} +${start + 1},${nextEnd - start} @@`];
  const append = (prefixChar, item) => {
    lines.push(`${prefixChar}${item.content}`);
    if (!item.newline) lines.push('\\ No newline at end of file');
  };
  for (let i = start; i < prefix; i++) append(' ', old[i]);
  for (let i = prefix; i < old.length - suffix; i++) append('-', old[i]);
  for (let i = prefix; i < next.length - suffix; i++) append('+', next[i]);
  for (let i = old.length - suffix; i < oldEnd; i++) append(' ', old[i]);
  return lines.join('\n') + '\n';
}

function versionAfter(version) {
  const parts = version.split('.').map(Number);
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

async function exportPack(source, skillText, outDir) {
  const destinationRoot = canonicalTarget(outDir);
  if (inside(source.root, destinationRoot)) fail('OPTIMIZER_OUTPUT_INSIDE_SOURCE');
  const nextVersion = versionAfter(source.variant.version);
  const destination = path.join(destinationRoot, `${source.catalogue.agentId}@${nextVersion}`);
  if (existsSync(destination)) fail('OPTIMIZER_OUTPUT_EXISTS');
  await mkdir(destinationRoot, { recursive: true });
  const staging = await mkdtemp(path.join(destinationRoot, '.skill-opt-'));
  try {
    await writePackCopy(source, staging, skillText, nextVersion);
    await rename(staging, destination);
    return destination;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Search train/val only; reveal holdout only after selecting the winner. */
export async function optimizeSkill({ agentDir, skillId, train, val, holdout, providerName = 'replay',
  maxRounds = 3, candidatesPerRound = 2, maxDemos = 2, minHoldoutScore = 0.90,
  proposeCandidates, trialRunner = runPackTrials, judge = null, rubric = null, calibration = null,
  outDir = null, reportPath = null } = {}) {
  finite(maxRounds, 'maxRounds', { min: 1, max: 20, integer: true });
  finite(candidatesPerRound, 'candidatesPerRound', { min: 1, max: 20, integer: true });
  finite(maxDemos, 'maxDemos', { min: 0, max: 20, integer: true });
  finite(minHoldoutScore, 'minHoldoutScore', { min: 0, max: 1 });
  if (typeof proposeCandidates !== 'function') fail('OPTIMIZER_PROPOSER_REQUIRED');
  if (!['replay', 'native', 'external'].includes(providerName)) fail('EVAL_PROVIDER_INVALID');
  const splitDigests = assertDisjointSplits(train, val, holdout);
  const source = packSource(agentDir, skillId);
  const original = source.skill.text;
  const score = (skillText, cases, baselineOutputs = null) => scoreSkillCandidate({ agentDir, skillId, skillText,
    cases, providerName, trialRunner, judge, rubric, calibration, baselineOutputs });
  const baselineTrain = await score(original, train);
  const baselineVal = await score(original, val);
  let bestSkill = original;
  let bestVal = baselineVal;
  let bestTrain = baselineTrain;
  const baselineTrainOutputs = new Map(baselineTrain.rows.map((row) => [row.id, row.output]));
  const baselineValOutputs = new Map(baselineVal.rows.map((row) => [row.id, row.output]));
  const history = [{ round: 0, trainScore: baselineTrain.score, valScore: baselineVal.score, skillSha256: sha(original) }];
  for (let round = 1; round <= maxRounds; round++) {
    const trainById = new Map(train.map((item) => [item.id, item]));
    const failures = bestTrain.rows.filter((row) => !row.pass).map((row) => failureSummary(row, trainById.get(row.id)));
    const demos = bestTrain.rows.filter((row) => row.pass).slice(0, maxDemos).map((row) => ({
      caseId: row.id, input: { prompt: trainById.get(row.id).input?.text ?? trainById.get(row.id).prompt,
        revision: trainById.get(row.id).input?.revision ?? trainById.get(row.id).revision ?? '',
        attachments: trainById.get(row.id).input?.attachments ?? trainById.get(row.id).attachments ?? [] },
      output: row.output,
    }));
    const proposed = await proposeCandidates({ currentSkill: bestSkill, failures, demos, round, count: candidatesPerRound });
    if (!Array.isArray(proposed) || proposed.length !== candidatesPerRound) fail('OPTIMIZER_PROPOSER_RESPONSE_INVALID');
    const previousBest = bestSkill;
    const candidates = [];
    for (const candidate of proposed) {
      const skillText = validateSkillText(typeof candidate === 'string' ? candidate : candidate?.skillText);
      const result = await score(skillText, val, baselineValOutputs);
      candidates.push({ skillSha256: sha(skillText), valScore: result.score, length: skillText.length });
      if (result.score > bestVal.score || (result.score === bestVal.score && skillText.length < bestSkill.length)) {
        bestSkill = skillText;
        bestVal = result;
      }
    }
    if (bestSkill !== previousBest) bestTrain = await score(bestSkill, train, baselineTrainOutputs);
    history.push({ round, candidates, bestValScore: bestVal.score, bestSkillSha256: sha(bestSkill), trainScore: bestTrain.score });
  }
  const baselineHoldout = await score(original, holdout);
  const baselineHoldoutOutputs = new Map(baselineHoldout.rows.map((row) => [row.id, row.output]));
  const winningHoldout = bestSkill === original ? baselineHoldout : await score(bestSkill, holdout, baselineHoldoutOutputs);
  const gatePassed = winningHoldout.score >= minHoldoutScore && winningHoldout.score >= baselineHoldout.score;
  const receipt = { schemaVersion: 1, kind: 'skill-optimization', source: baselineTrain.source,
    agentId: source.catalogue.agentId, baselineVariant: source.catalogue.stable, skillId,
    metricBasis: judge ? 'L1-gated-calibrated-binary-judge' : 'L1-assertion-pass-rate',
    ...(judge ? { rubricId: rubric?.id || null, calibrationSha256: calibration?.artifactSha256 || null } : {}),
    splitDigests, splitCounts: { train: train.length, val: val.length, holdout: holdout.length },
    baselineSkillSha256: sha(original), winningSkillSha256: sha(bestSkill),
    scores: { baseline: { train: baselineTrain.score, val: baselineVal.score, holdout: baselineHoldout.score },
      winner: { train: bestTrain.score, val: bestVal.score, holdout: winningHoldout.score } },
    history, gate: { passed: gatePassed, minHoldoutScore, baselineHoldoutScore: baselineHoldout.score,
      winningHoldoutScore: winningHoldout.score, reasonCodes: gatePassed ? [] : ['HOLDOUT_GATE_REJECTED'] } };
  const patch = createSkillPatch(original, bestSkill,
    `a/${source.relativeSkill.split(path.sep).join('/')}`, `b/${source.relativeSkill.split(path.sep).join('/')}`);
  const report = reportPath ? canonicalTarget(reportPath) : null;
  if (report) {
    if (inside(source.root, report)) fail('OPTIMIZER_OUTPUT_INSIDE_SOURCE');
    await mkdir(path.dirname(report), { recursive: true });
    await writeFile(report, JSON.stringify(receipt, null, 2) + '\n');
    await writeFile(path.join(path.dirname(report), 'SKILL.md.patch'), patch);
  }
  if (!gatePassed) {
    const error = Object.assign(new Error('Winning skill failed the untouched holdout gate'),
      { code: 'HOLDOUT_GATE_REJECTED', receipt });
    throw error;
  }
  if (outDir && bestSkill !== original) receipt.exportedPackDir = await exportPack(source, bestSkill, outDir);
  if (report && receipt.exportedPackDir) await writeFile(report, JSON.stringify(receipt, null, 2) + '\n');
  return { receipt, patch, skillText: bestSkill };
}
