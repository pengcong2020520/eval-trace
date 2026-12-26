// The ID is supplied by the producer. Reserved semantic roles are used
// for specialized diagnosis and escalation, independently of the label.
const roles = new Set(['delivery', 'consent', 'safety', 'intent', 'facts', 'use', 'quality', 'human']);
export const assessmentLimit = 64;
export function compatibleCategory(id, category) {
  return category === undefined || (roles.has(category) && (!roles.has(id) || category === id));
}
