// Reproducible handwritten protocol fixtures. This script never contacts a model.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { buildReplayRequest, defaultTapeDir, variantRequestOptions } from '../runtime/replay-request.mjs';
import { computeRequestFingerprint } from '../scripts/replay-tap.mjs';
import { loadWalkthrough, resolveFixtureReferences } from './walkthrough.mjs';
import suite from './golden-dataset/core-l1.json' with { type: 'json' };

const { fixture, scenario, skills: demoSkills } = loadWalkthrough();
const { prompt: DEMO_PROMPT, revision: DEMO_REVISION, attachments: DEMO_ATTACHMENTS } = scenario;
const digest = (value) => createHash('sha256').update(value).digest('hex');
async function writeTape(directory, request, text, hashes) {
  const fingerprint = computeRequestFingerprint(request);
  const tools = [...hashes].map(([skillName, sha256]) => ({
    name: 'skill_read',
    skillName,
    status: 'completed',
    sha256,
  }));
  const response = {
    status: 'completed',
    model: request.model,
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    protocolEvidence: { tools },
  };
  const events = [
    { type: 'response.output_text.delta', delta: text.slice(0, 47) },
    { type: 'response.output_text.delta', delta: text.slice(47) },
    { type: 'response.completed', response },
  ];
  const bytes = Buffer.from(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
  const chunks = [bytes.subarray(0, 63), bytes.subarray(63, 101), bytes.subarray(101)];
  await writeFile(
    new URL(`${fingerprint}.json`, directory),
    JSON.stringify(
      {
        schemaVersion: 1,
        fingerprint,
        request,
        provenance: {
          kind: 'handwritten-protocol-fixture',
          liveModel: false,
          ...(directory === defaultTapeDir
            ? { created: fixture.created }
            : { derivedFrom: 'bundled-protocol-contract' }),
          purpose: 'Deterministic workflow contract; does not measure model quality.',
        },
        responseSha256: digest(bytes),
        chunksBase64: chunks.map((c) => c.toString('base64')),
      },
      null,
      2,
    ) + '\n',
  );
}

// Each packaged variant has its own exact request fingerprints. A runtime
// miss must not retry with different instructions to obtain a passing result.
// Materialize the whole example suite inside the pack, where references to
// outside files are forbidden. Do not maintain a second hand-picked subset.
await writeFile(
  new URL('../agents/l1-suite.json', import.meta.url),
  JSON.stringify(
    suite.map((row) => resolveFixtureReferences(row, true)),
    null,
    2,
  ) + '\n',
);
const { versions } = loadVersionedCatalogue();
const packDirectory = new URL('../agents/replay-tapes/', import.meta.url);
let count = 0;
for (const variant of [null, ...versions]) {
  const directory = variant ? packDirectory : defaultTapeDir;
  await mkdir(directory, { recursive: true });
  const options = variant ? variantRequestOptions(variant) : {};
  for (const attachments of [[], DEMO_ATTACHMENTS]) {
    for (const [step, outputs] of Object.entries(fixture.outputs)) {
      for (const revision of ['', DEMO_REVISION]) {
        const request = await buildReplayRequest({ prompt: DEMO_PROMPT, step, revision, attachments, ...options });
        const hashes = variant
          ? variant.skills.filter((item) => item.required).map((item) => [item.id, item.sha256])
          : demoSkills.map((id) => [id, digest(request.instructions)]);
        await writeTape(directory, request, outputs[revision ? 'revised' : 'initial'], hashes);
        count++;
      }
    }
  }
}
// The other contracts have pre-existing handwritten answers. Repackage
// these offline only. A provider never remaps a miss at request time.
const inputs = new Set(suite.map((item) => item.prompt));
for (const file of await readdir(defaultTapeDir)) {
  if (!file.endsWith('.json')) continue;
  const tape = JSON.parse(await readFile(new URL(file, defaultTapeDir), 'utf8'));
  const request = tape.request;
  const prompt = request.input[0].content[0].text;
  if (!inputs.has(prompt) || prompt === DEMO_PROMPT) continue;
  const bytes = Buffer.concat(tape.chunksBase64.map((part) => Buffer.from(part, 'base64')));
  if (
    tape.provenance.kind !== 'handwritten-protocol-fixture' ||
    tape.provenance.liveModel !== false ||
    tape.fingerprint !== computeRequestFingerprint(request) ||
    digest(bytes) !== tape.responseSha256
  )
    throw Error('INVALID_FIXTURE');
  const completed = JSON.parse(bytes.toString().trimEnd().split('\n\n').at(-1).slice(6));
  if (completed.type !== 'response.completed' || completed.response.status !== 'completed')
    throw Error('INVALID_FIXTURE');
  const text = completed.response.output[0].content[0].text;
  if (!text.trim()) throw Error('INVALID_FIXTURE');
  for (const variant of versions) {
    const body = await buildReplayRequest({
      prompt,
      ...request.workflow,
      attachments: request.references,
      ...variantRequestOptions(variant),
    });
    const hashes = variant.skills.filter((item) => item.required).map((item) => [item.id, item.sha256]);
    await writeTape(packDirectory, body, text, hashes);
    count++;
  }
}
console.log(`Built ${count} handwritten protocol tapes; model API calls: 0.`);
