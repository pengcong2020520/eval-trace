import { example } from './example.mjs';
import profile from '../../../examples/consultation/evaluation.json' with { type: 'json' };
export const { bindChannel } = example;
export function stayedPublic(channelEvidence, chat) {
  const [topic, spec] = Object.entries(profile.topics).find(([, spec]) => spec.receipt);
  return bindChannel({ topic, chat, channelEvidence, l1: [[spec.receipt.checkId, false]] }).l1[0][1];
}
