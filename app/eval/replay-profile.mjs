import { createHash } from 'node:crypto';
import { walkthroughCases } from './walkthrough.mjs';
import { assertTrustedCatalogue } from '../agents/catalogue.mjs';

const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

// The original protocol demonstration is an explicit, isolated dataset.
// Neither the name of an agent nor the contents of an HTTP job select it.
export function bundledReplayProfile() {
  const cases = walkthroughCases();
  return Object.freeze({
    kind: 'bundled-example',
    cases,
    options: {},
    variant: null,
    agentHash: null,
    agentId: null,
    configDigest: digest(['bundled-example', cases]),
  });
}

export function packReplayProfile(catalogue, tapeDir = null) {
  assertTrustedCatalogue(catalogue);
  const variant = catalogue.candidate || catalogue.stable;
  const descriptor = catalogue.variants[variant];
  const cases = catalogue.l1Cases;
  const options = { catalogue, tapeDir };
  const kind = catalogue.exampleOnly ? 'bundled-example' : 'agent-pack';
  return Object.freeze({
    kind,
    cases,
    options,
    variant,
    agentHash: descriptor.hash,
    agentId: catalogue.agentId,
    configDigest: digest([kind, catalogue.agentId, variant, descriptor.hash, cases]),
  });
}

export function profileForProvider(provider) {
  if (Object.hasOwn(provider, 'replayProfile')) return provider.replayProfile;
  if (!provider.catalogue) return null;
  try {
    return packReplayProfile(provider.catalogue);
  } catch {
    return null;
  }
}
