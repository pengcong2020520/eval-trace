// Explicit compatibility entry point for demonstration scripts and fixtures.
import { loadWalkthrough } from './walkthrough.mjs';
const { scenario, fixture } = loadWalkthrough();
export const DEMO_SCENARIO = scenario;
export const { prompt: DEMO_PROMPT, revision: DEMO_REVISION, attachments: DEMO_ATTACHMENTS } = scenario;
export const DEMO_ASSERTIONS = fixture.assertions;
export const DEMO_MUTATION = fixture.mutation;
