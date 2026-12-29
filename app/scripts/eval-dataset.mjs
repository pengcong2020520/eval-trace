import path from 'node:path';
import { mkdir, readFile, lstat, writeFile, rm, rmdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cliFailure } from '../eval/cli.mjs';
import { assertSafeExport, bundleDocuments, describeFiles, exportDatasetTarget, fileText, slices, validateDatasetVersion } from '../eval/dataset-export.mjs';
import { validateDataset } from '../eval/dataset.mjs';
import { assertDisjointSplits } from '../eval/split-identity.mjs';
import { digest, fail } from '../eval/validation.mjs';
import { rejectConsoleSnapshot } from './console-snapshot.mjs';

const manifestName = 'dataset-manifest.json';

async function readInput(file) {
  if (!file) fail('EVAL_INPUT_REQUIRED');
  try {
    const text = await readFile(file, 'utf8');
    return file.endsWith('.jsonl') ? text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)) : JSON.parse(text);
  } catch { fail('EVAL_INPUT_READ_FAILED'); }
}

function inspectManifest(manifest) {
  const { sha256, ...content } = manifest ?? {};
  if (content.kind !== 'eval-dataset-manifest' || content.schemaVersion !== 1 || content.eligibleForLive !== false ||
      !['regression', 'calibration', 'optimization'].includes(content.target) || sha256 !== digest(content)) fail('DATASET_MANIFEST_INVALID');
  validateDatasetVersion(content.datasetVersion);
  const names = content.target === 'optimization' ? ['train.json', 'val.json', 'holdout.json'] : [content.target + '.json'];
  if (names.length !== Object.keys(content.files ?? {}).length || !names.every(name => content.files[name])) fail('DATASET_MANIFEST_INVALID');
  assertSafeExport(content);
  return names;
}

function checkDocuments(manifest, documents) {
  const rows = [];
  for (const name of inspectManifest(manifest)) {
    const doc = documents[name];
    const meta = manifest.files[name];
    if (doc.target !== manifest.target || doc.datasetVersion !== manifest.datasetVersion || doc.eligibleForLive !== false ||
        doc.source !== manifest.source || doc.schemaVersion !== manifest.schemaVersion) fail('DATASET_MANIFEST_MISMATCH');
    assertSafeExport(doc);
    const entries = doc.target === 'calibration' ? doc.records : doc.cases;
    if (!Array.isArray(entries) || !entries.length || entries.length !== meta.count ||
        digest(slices(entries)) !== digest(meta.slices)) fail('DATASET_MANIFEST_MISMATCH');
    if (doc.target !== 'calibration') validateDataset(entries);
    if (doc.target === 'optimization' && doc.split + '.json' !== name) fail('DATASET_MANIFEST_MISMATCH');
    rows.push(...entries);
  }
  if (rows.length !== manifest.total || digest(slices(rows)) !== digest(manifest.slices)) fail('DATASET_MANIFEST_MISMATCH');
  if (manifest.target === 'optimization') {
    assertDisjointSplits(documents['train.json'].cases, documents['val.json'].cases, documents['holdout.json'].cases);
  }
}

export async function verifyDatasetBundle(directory) {
  const manifestPath = path.join(directory, manifestName);
  if (!(await lstat(manifestPath)).isFile()) fail('INVALID_MANIFEST_FILENAME');
  const manifest = await readInput(manifestPath);
  const documents = {};
  // Only open filenames from the fixed target contract, never arbitrary manifest paths.
  for (const name of inspectManifest(manifest)) {
    const filename = path.join(directory, name);
    if (!(await lstat(filename)).isFile()) fail('INVALID_MANIFEST_FILENAME');
    const bytes = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(filename));
    if (digest(bytes) !== manifest.files[name].sha256) fail('DATASET_FILE_HASH_MISMATCH');
    documents[name] = JSON.parse(bytes);
  }
  checkDocuments(manifest, documents);
  return manifest;
}

async function writeBundle(directory, documents, manifest) {
  await mkdir(path.dirname(directory), { recursive: true, mode: 0o700 });
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') fail('DATASET_OUTPUT_EXISTS');
    throw error;
  }
  const written = [];
  try {
    // Publish the manifest last. Never replace an existing bundle.
    for (const [name, doc] of Object.entries({ ...documents, [manifestName]: manifest })) {
      const file = path.join(directory, name);
      await writeFile(file, fileText(doc), { flag: 'wx', mode: 0o600 });
      written.push(file);
    }
    await verifyDatasetBundle(directory);
  } catch (error) {
    for (const file of written) await rm(file, { force: true });
    await rmdir(directory).catch(() => {});
    throw error;
  }
}

export async function runDatasetCli(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: {
    input: { type: 'string' }, target: { type: 'string' }, 'out-dir': { type: 'string' },
    'dataset-version': { type: 'string' }, 'split-ratios': { type: 'string' }, 'min-per-split': { type: 'string' },
    seed: { type: 'string' }, 'validate-only': { type: 'boolean' }, verify: { type: 'string' },
  } });
  if (values.verify !== undefined) {
    if (!values.verify || Object.keys(values).length !== 1) fail('INVALID_VERIFY_OPTIONS');
    return { mode: 'verify', manifest: await verifyDatasetBundle(values.verify) };
  }
  const input = await readInput(values.input);
  let exported;
  if (input?.manifest) {
    // A targeted download carries its own immutable target, version and split policy.
    if (Object.keys(values).some(key => !['input', 'out-dir', 'validate-only'].includes(key))) fail('IMMUTABLE_BUNDLE_OPTIONS');
    const { sha256, ...payload } = input;
    inspectManifest(payload.manifest);
    if (sha256 !== digest(payload) || digest(describeFiles(payload)) !== digest(payload.manifest.files)) fail('DATASET_MANIFEST_MISMATCH');
    exported = input;
  } else {
    const cases = Array.isArray(input) ? input : input?.cases;
    rejectConsoleSnapshot(cases ?? input?.items);
    if (!Array.isArray(cases)) fail('INVALID_DATASET_INPUT');
    if (input?.sha256 && input.sha256 !== digest(JSON.stringify({ schemaVersion: input.schemaVersion, source: input.source, cases }))) {
      fail('DATASET_SOURCE_HASH_MISMATCH');
    }
    exported = exportDatasetTarget(cases, {
      target: values.target ?? 'regression', datasetVersion: values['dataset-version'], seed: values.seed,
      ratios: values['split-ratios'], minPerSplit: values['min-per-split'] === undefined ? undefined : Number(values['min-per-split']),
    });
    if (!exported.manifest) fail('INVALID_EXPORT_TARGET');
  }
  const { manifest } = exported;
  const documents = bundleDocuments(exported);
  checkDocuments(manifest, documents);
  const directory = values['out-dir'] ?? path.join('artifacts', 'dataset-export', manifest.datasetVersion, manifest.target);
  if (!values['validate-only']) await writeBundle(directory, documents, manifest);
  return {
    mode: values['validate-only'] ? 'validate-only' : 'export', target: manifest.target,
    datasetVersion: manifest.datasetVersion, eligibleForLive: false, manifest,
    writtenFiles: values['validate-only'] ? [] : [...Object.keys(documents), manifestName],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await runDatasetCli(), null, 2)); }
  catch (error) {
    cliFailure(error);
    if (error.code === 'EVAL_CONSOLE_SNAPSHOT') console.error(error.message);
  }
}
