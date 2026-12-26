import service from '../../../examples/consultation/service.json' with { type: 'json' };
import { createDialogueSupport } from '../conversations/support.mjs';
export const { retain, guide, risk } = createDialogueSupport(service);
