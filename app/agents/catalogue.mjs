import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = Symbol('validated-versioned-catalogue');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const fail = (message) => { throw Object.assign(new Error(message), { code: 'CATALOGUE_INVALID' }); };
function canonical(value) { if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`; if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => JSON.stringify(key)+':'+canonical(value[key])).join(',')}}`; return JSON.stringify(value); }
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function read(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || /[\\\0:]/.test(relative) || relative.split('/').some((part) => !part || part === '.' || part === '..')) fail('Catalogue paths must stay inside the trusted root');
  let current = root;
  for (const part of relative.split('/')) { current = path.join(current, part); const stat = lstatSync(current); if (stat.isSymbolicLink()) fail('Catalogue symlinks are rejected'); }
  const stat = lstatSync(current); if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024 || !realpathSync(current).startsWith(root + path.sep)) fail('Catalogue files must be bounded independent regular files');
  return { text: readFileSync(current, 'utf8'), fullPath: current };
}
function bundleFile(base, value) { if (typeof value !== 'string' || value.split('/').some((part) => !part || part === '.' || part === '..') || path.isAbsolute(value) || /[\\\0:]/.test(value)) fail('Bundle references must be safe relative paths'); return path.posix.join(base, value); }
export function loadVersionedCatalogue({ root = fileURLToPath(new URL('./', import.meta.url)), index = 'catalogue.json' } = {}) {
  root = realpathSync(root);
  const manifest = JSON.parse(read(root, index).text), variants = {};
  if (manifest.schemaVersion !== '1.0' || !/^[a-z][a-z0-9-]{0,63}$/.test(manifest.agentId || '') || !manifest.variants || Object.keys(manifest.variants).length < 2) fail('A versioned stable/candidate manifest is required');
  for (const [variant, filename] of Object.entries(manifest.variants)) {
    const bundle = JSON.parse(read(root, filename).text), base = path.posix.dirname(filename);
    if (bundle.schemaVersion !== '1.0' || bundle.agent?.id !== manifest.agentId || !/^\d+\.\d+\.\d+$/.test(bundle.agent?.version || '') || variant !== `${bundle.agent.id}@${bundle.agent.version}`) fail('Variant identity must match the declared bundle version');
    if (bundle.execution?.sandbox !== 'read-only' || bundle.execution.nativeShell !== false || bundle.execution.nativeFileWrite !== false || bundle.execution.approvalPolicy !== 'never') fail('Bundles must declare the restricted runtime');
    if (!Array.isArray(bundle.tools) || !bundle.tools.includes('skill_read') || !bundle.tools.includes('read_file') || new Set(bundle.tools).size !== bundle.tools.length || bundle.tools.some((name) => !/^[a-z][a-z0-9_]{0,63}$/.test(name))) fail('Invalid tool inventory');
    if (!Array.isArray(bundle.skills) || !bundle.skills.length || !bundle.skills.some((skill) => skill.id === 'spec-writer') || new Set(bundle.skills.map((skill) => skill.id)).size !== bundle.skills.length) fail('A unique writing skill is required');
    const role = read(root, bundleFile(base, bundle.role)), skills = bundle.skills.map((skill) => { if (!/^[a-z][a-z0-9-]{0,63}$/.test(skill.id)) fail('Invalid skill ID'); const source = read(root, bundleFile(base, skill.path)); return { id: skill.id, text: source.text, path: source.fullPath, sha256: sha(source.text) }; });
    if (!role.text.trim() || skills.some((skill) => !skill.text.trim()) || !Array.isArray(bundle.workflow?.steps) || bundle.workflow.steps.length !== 2 || bundle.workflow.steps[0].id !== 'outline' || bundle.workflow.steps[0].confirm !== true || bundle.workflow.steps[1].id !== 'final') fail('A complete two-step review workflow is required');
    for (const scene of ['quality','fast']) if (!Number.isInteger(bundle.scenes?.[scene]?.maxOutputTokens) || bundle.scenes[scene].maxOutputTokens < 1 || bundle.scenes[scene].maxOutputTokens > 65536) fail('Scene output caps must be1..65536');
    const artifact = { bundle, role: role.text, skills: skills.map(({id,text}) => ({id,text})) };
    variants[variant] = freeze({ variant, id: bundle.agent.id, version: bundle.agent.version, hash: sha(canonical(artifact)), instructions: role.text, skills, config: bundle });
  }
  if (manifest.stable === manifest.candidate || !variants[manifest.stable] || !variants[manifest.candidate] || variants[manifest.stable].hash === variants[manifest.candidate].hash) fail('Stable and candidate must be distinct verified versions');
  const result = { agentId: manifest.agentId, stable: manifest.stable, candidate: manifest.candidate, stableVersion:manifest.stable, candidateVersion:manifest.candidate, versions:Object.values(variants), variants,
    hashFor(variant) { if (!variants[variant]) fail('Unknown catalogue variant'); return variants[variant].hash; },
    byHash(hash) { const value = Object.values(variants).find((item) => item.hash === hash); if (!value) fail('Unknown descriptor hash'); return value; }, [MARK]: true };
  return freeze(result);
}
export function assertTrustedCatalogue(catalogue) { if (!catalogue?.[MARK]) fail('Use the validated catalogue loader, not client-supplied descriptors'); return catalogue; }
export const loadAgentCatalogue = loadVersionedCatalogue;
