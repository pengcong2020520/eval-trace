// Compatibility adapter for recordings created with the original rubric.
// New integrations use createConversationEvaluator and supply a local profile.
import { createConversationEvaluator } from '../conversations/batch.mjs';
import profile from '../../../examples/consultation/evaluation.json' with { type: 'json' };

export const example = createConversationEvaluator(profile, { legacyReceipts: true });
