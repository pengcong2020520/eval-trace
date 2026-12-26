import { existsSync, readFileSync } from 'node:fs';
import { scenarioFromData } from '../agents/scenario.mjs';

const materials = {
  fixture: new URL('./fixtures/demo.json', import.meta.url),
  scenario: new URL('../agents/scenario.json', import.meta.url),
  catalogue: new URL('../agents/catalogue.json', import.meta.url),
  suite: new URL('./golden-dataset/core-l1.json', import.meta.url),
  recordings: new URL('./fixtures/replay-tapes/', import.meta.url),
};
export const hasWalkthrough = () => Object.values(materials).every((file) => existsSync(file));

export function walkthroughCases() {
  return JSON.parse(readFileSync(materials.suite, 'utf8')).map((row) => resolveFixtureReferences(row, true));
}

// A server with an operator pack need not install any walkthrough materials.
// Loading the bundled example is a separate, deliberate operation.
export function loadWalkthrough() {
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  const fixture = read(materials.fixture);
  return {
    scenario: scenarioFromData(read(materials.scenario)),
    fixture,
    skills: [fixture.assertions.mustReadSkill].filter(Boolean),
    skillFile: new URL(fixture.skillFile, new URL('./fixtures/', import.meta.url)),
  };
}

// The legacy shorthand is meaningful only inside the bundled example. Agent
// packs and user datasets must supply their own inline reference material.
export function resolveFixtureReferences(row, allowExample = false) {
  if (row?.referenceFixture === undefined) return row;
  if (
    !allowExample ||
    row.referenceFixture !== 'demo' ||
    row.attachments !== undefined ||
    row.input?.attachments !== undefined
  ) {
    throw Object.assign(new Error('Unexpected reference fixture'), { code: 'EVAL_DATASET_ATTACHMENT_INVALID' });
  }
  const { referenceFixture, ...scenario } = row;
  return { ...scenario, attachments: loadWalkthrough().scenario.attachments };
}
