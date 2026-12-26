import { scenarioFromData } from './scenario.mjs';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = Symbol('validated-versioned-catalogue');
const DEFAULT_ROOT = fileURLToPath(new URL('./', import.meta.url));
const SUPPORTED_SCHEMA_VERSIONS = new Set(['1.0', '2.0']);
const VALID_WRITE_ROOTS = new Set(['drafts', 'outputs']);
const MAX_WORKFLOW_STEPS = 10;
const MAX_CATALOGUE_FILE_BYTES = 256 * 1024;

export const DEFAULT_WORKFLOW_STEPS = freeze([
  { id: 'review', label: 'Review', confirm: true, writes: ['drafts'], checks: ['file-exists', 'format'] },
  { id: 'deliver', label: 'Deliver', confirm: false, writes: ['outputs'], checks: ['file-exists', 'format'] },
]);

const sha = (text) => createHash('sha256').update(text).digest('hex');

function fail(message) {
  throw Object.assign(new Error(message), { code: 'CATALOGUE_INVALID' });
}

function canonical(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function isSafeRelativePath(relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || /[\\\0:]/.test(relative)) {
    return false;
  }
  return !relative.split('/').some((part) => !part || part === '.' || part === '..');
}

function readSafeFile(root, relative) {
  if (!isSafeRelativePath(relative)) {
    fail('Catalogue paths must stay inside the trusted root');
  }
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      fail(`Catalogue file not found: ${relative}`);
    }
    if (stat.isSymbolicLink()) {
      fail('Catalogue symlinks are rejected');
    }
  }
  const stat = lstatSync(current);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > MAX_CATALOGUE_FILE_BYTES ||
    !realpathSync(current).startsWith(root + path.sep)
  ) {
    fail('Catalogue files must be bounded independent regular files');
  }
  return { text: readFileSync(current, 'utf8'), fullPath: current };
}

function resolveBundleFile(base, value) {
  if (!isSafeRelativePath(value)) {
    fail('Bundle references must be safe relative paths');
  }
  return base === '.' ? value : path.posix.join(base, value);
}

function parseJsonObject(text, label) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail(`${label} must be valid JSON`);
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    fail(`${label} must be a JSON object`);
  }
  return value;
}

function defaultStepLabel(stepId, confirm) {
  const title = stepId
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  if (confirm) return `${title} & review`;
  return title;
}

function normalizeWorkflowSteps(workflow, agentId) {
  const rawSteps = workflow?.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length < 1 || rawSteps.length > MAX_WORKFLOW_STEPS) {
    fail(`Workflow must declare 1..${MAX_WORKFLOW_STEPS} steps`);
  }
  const seenIds = new Set();
  const steps = rawSteps.map((step, index) => {
    if (!step || Array.isArray(step) || typeof step !== 'object') {
      fail('Each workflow step must be an object');
    }
    if (typeof step.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(step.id) || seenIds.has(step.id)) {
      fail('Each workflow step must have a unique valid id');
    }
    seenIds.add(step.id);
    if (step.confirm !== undefined && typeof step.confirm !== 'boolean') {
      fail('Workflow step confirm must be a boolean');
    }
    const isLast = index === rawSteps.length - 1;
    const confirm = step.confirm ?? false;
    let writes;
    if (step.writes === undefined) {
      writes = [isLast ? 'outputs' : 'drafts'];
    } else {
      if (
        !Array.isArray(step.writes) ||
        !step.writes.length ||
        step.writes.some((rootName) => !VALID_WRITE_ROOTS.has(rootName))
      ) {
        fail('Workflow step writes must list drafts and/or outputs');
      }
      writes = [...new Set(step.writes)];
    }
    let checks;
    if (step.checks === undefined) {
      checks = ['file-exists', 'format'];
    } else {
      if (
        !Array.isArray(step.checks) ||
        step.checks.some((name) => typeof name !== 'string' || !name.trim() || name.length > 64)
      ) {
        fail('Workflow step checks must be non-empty strings');
      }
      checks = [...new Set(step.checks)];
    }
    if (step.label !== undefined && (typeof step.label !== 'string' || !step.label.trim() || step.label.length > 80)) {
      fail('Workflow step label must contain 1..80 characters');
    }
    return {
      id: step.id,
      label: step.label ? step.label.trim() : defaultStepLabel(step.id, confirm),
      confirm,
      writes,
      checks,
    };
  });
  const workflowId = typeof workflow?.id === 'string' && workflow.id.trim() ? workflow.id.trim() : agentId;
  return { id: workflowId, steps };
}

function normalizeScenes(bundle) {
  const qualityCap = bundle.scenes?.quality?.maxOutputTokens;
  if (!Number.isInteger(qualityCap) || qualityCap < 1 || qualityCap > 65536) {
    fail('Scene output caps must be 1..65536');
  }
  const hasFast = bundle.scenes?.fast !== undefined;
  if (bundle.schemaVersion === '1.0' && !hasFast) {
    fail('Scene output caps must be 1..65536');
  }
  const fastCap = hasFast ? bundle.scenes.fast?.maxOutputTokens : qualityCap;
  if (!Number.isInteger(fastCap) || fastCap < 1 || fastCap > 65536) {
    fail('Scene output caps must be 1..65536');
  }
  return {
    quality: { maxOutputTokens: qualityCap },
    fast: { maxOutputTokens: fastCap },
  };
}

function loadManifest(root, index) {
  if (index === 'catalogue.json' && !existsSync(path.join(root, index)) && existsSync(path.join(root, 'agent.json'))) {
    const bundle = parseJsonObject(readSafeFile(root, 'agent.json').text, 'Agent bundle');
    const agentId = bundle.agent?.id;
    const version = bundle.agent?.version;
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(agentId || '') || !/^\d+\.\d+\.\d+$/.test(version || '')) {
      fail('Standalone agent bundle must declare valid agent.id and semver agent.version');
    }
    const variant = `${agentId}@${version}`;
    return {
      schemaVersion: bundle.schemaVersion,
      agentId,
      stable: variant,
      candidate: null,
      variants: { [variant]: 'agent.json' },
    };
  }
  return parseJsonObject(readSafeFile(root, index).text, 'Catalogue manifest');
}

export function loadVersionedCatalogue({ root = DEFAULT_ROOT, index = 'catalogue.json' } = {}) {
  let resolvedRoot;
  try {
    resolvedRoot = realpathSync(root);
  } catch {
    fail(`Catalogue root does not exist: ${root}`);
  }
  const manifest = loadManifest(resolvedRoot, index);
  const variantEntries =
    manifest.variants && !Array.isArray(manifest.variants) && typeof manifest.variants === 'object'
      ? Object.entries(manifest.variants)
      : [];
  if (
    !SUPPORTED_SCHEMA_VERSIONS.has(manifest.schemaVersion) ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(manifest.agentId || '') ||
    variantEntries.length < 1
  ) {
    fail('A valid versioned catalogue manifest with at least one variant is required');
  }

  const variants = {};
  for (const [variant, filename] of variantEntries) {
    const bundle = parseJsonObject(readSafeFile(resolvedRoot, filename).text, `Bundle ${variant}`);
    const base = path.posix.dirname(filename);
    if (
      !SUPPORTED_SCHEMA_VERSIONS.has(bundle.schemaVersion) ||
      bundle.agent?.id !== manifest.agentId ||
      !/^\d+\.\d+\.\d+$/.test(bundle.agent?.version || '') ||
      variant !== `${bundle.agent.id}@${bundle.agent.version}`
    ) {
      fail('Variant identity must match the declared bundle version');
    }
    if (
      bundle.execution?.sandbox !== 'read-only' ||
      bundle.execution.nativeShell !== false ||
      bundle.execution.nativeFileWrite !== false ||
      bundle.execution.approvalPolicy !== 'never'
    ) {
      fail('Bundles must declare the restricted runtime');
    }
    if (
      !Array.isArray(bundle.tools) ||
      new Set(bundle.tools).size !== bundle.tools.length ||
      bundle.tools.some((name) => typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(name))
    ) {
      fail('Invalid tool inventory');
    }

    const usesSkillRead = bundle.tools.includes('skill_read');
    const rawSkills = bundle.skills === undefined ? [] : bundle.skills;
    if (!Array.isArray(rawSkills) || new Set(rawSkills.map((skill) => skill?.id)).size !== rawSkills.length) {
      fail('Declared skills must be an array with unique IDs');
    }
    if (usesSkillRead && rawSkills.length < 1) {
      fail('At least one unique declared skill is required when skill_read is enabled');
    }

    const role = readSafeFile(resolvedRoot, resolveBundleFile(base, bundle.role));
    if (!role.text.trim()) {
      fail('Role instructions must be non-empty');
    }

    const skills = rawSkills.map((skill) => {
      if (!skill || typeof skill !== 'object' || !/^[a-z][a-z0-9-]{0,63}$/.test(skill.id || '')) {
        fail('Invalid skill ID');
      }
      if (skill.required !== undefined && typeof skill.required !== 'boolean') {
        fail('Skill required flag must be a boolean');
      }
      const required = skill.required ?? true;
      if (required && !usesSkillRead) {
        fail('Required skills cannot be declared when skill_read is not in tools');
      }
      const source = readSafeFile(resolvedRoot, resolveBundleFile(base, skill.path));
      if (!source.text.trim()) {
        fail(`Skill file must be non-empty: ${skill.id}`);
      }
      return {
        id: skill.id,
        required,
        text: source.text,
        path: source.fullPath,
        sha256: sha(source.text),
      };
    });

    const workflow = normalizeWorkflowSteps(bundle.workflow, bundle.agent.id);
    const scenes = normalizeScenes(bundle);
    const artifact = {
      bundle,
      role: role.text,
      skills: skills.map(({ id, text }) => ({ id, text })),
    };

    variants[variant] = freeze({
      variant,
      id: bundle.agent.id,
      bundleDirectory: base,
      version: bundle.agent.version,
      hash: sha(canonical(artifact)),
      instructions: role.text,
      skills,
      requiredSkills: skills.filter((skill) => skill.required).map((skill) => skill.id),
      workflow,
      steps: workflow.steps,
      scenes,
      config: bundle,
    });
  }

  const stable = manifest.stable || (variantEntries.length === 1 ? variantEntries[0][0] : null);
  if (!stable || !variants[stable]) {
    fail('A verified stable variant is required');
  }
  const candidate = manifest.candidate ?? null;
  if (candidate !== null) {
    if (!variants[candidate]) {
      fail('Candidate variant must exist in manifest variants');
    }
    if (variantEntries.length >= 2 && (stable === candidate || variants[stable].hash === variants[candidate].hash)) {
      fail('Stable and candidate must be distinct verified versions');
    }
  } else if (manifest.schemaVersion === '1.0' && variantEntries.length >= 2) {
    fail('Stable and candidate must be distinct verified versions');
  }

  // A pack may opt into a bounded local L1 suite. Without one, only
  // reviewed cases supplied by this installation are evaluated.
  if (manifest.exampleOnly !== undefined && typeof manifest.exampleOnly !== 'boolean') fail('Invalid exampleOnly flag');
  let l1Cases = [];
  if (manifest.l1Suite !== undefined) {
    const file = readSafeFile(resolvedRoot, manifest.l1Suite);
    try { l1Cases = JSON.parse(file.text); } catch { fail('Invalid L1 suite'); }
    if (!Array.isArray(l1Cases) || !l1Cases.length || l1Cases.length > 100 ||
        l1Cases.some(item => !item || typeof item.id !== 'string' || !item.id.trim() ||
          typeof item.prompt !== 'string' || !item.prompt.trim() || !item.l1Assertions ||
          item.referenceFixture !== undefined) || new Set(l1Cases.map(item => item.id)).size !== l1Cases.length) {
      fail('Invalid L1 suite');
    }
  }
  const result = {
    l1Cases,
    exampleOnly: manifest.exampleOnly === true,
    root: resolvedRoot,
    scenario: manifest.scenario === undefined ? null :
      scenarioFromData(parseJsonObject(readSafeFile(resolvedRoot, manifest.scenario).text, 'Scenario')),
    agentId: manifest.agentId,
    stable,
    candidate,
    stableVersion: stable,
    candidateVersion: candidate,
    versions: Object.values(variants),
    variants,
    hashFor(variant) {
      if (!variants[variant]) fail('Unknown catalogue variant');
      return variants[variant].hash;
    },
    byHash(hash) {
      const value = Object.values(variants).find((item) => item.hash === hash);
      if (!value) fail('Unknown descriptor hash');
      return value;
    },
    [MARK]: true,
  };
  return freeze(result);
}

export function assertTrustedCatalogue(catalogue) {
  if (!catalogue?.[MARK]) {
    fail('Use the validated catalogue loader, not client-supplied descriptors');
  }
  return catalogue;
}

export const loadAgentCatalogue = loadVersionedCatalogue;
