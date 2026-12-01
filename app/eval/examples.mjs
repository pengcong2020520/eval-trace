import { DEMO_PROMPT, DEMO_ASSERTIONS } from './scenario.mjs';
import { digest } from './validation.mjs';
import { judgeFingerprint } from './calibration.mjs';

export const exampleRubric = { id: 'scope', version: 'fixture-v1', instruction: 'Use only the latest reviewed limit and keep unresolved facts explicit.' };
export const exampleJudge = { model: 'fixture-judge', modelRevision: 'not-a-live-model' };
export function calibrationFixtureRecords() {
  const fingerprint = judgeFingerprint({ rubric: exampleRubric, ...exampleJudge });
  return Array.from({ length: 60 }, (_, i) => {
    const input = `Handwritten arithmetic fixture input ${i}`, candidateOutput = `Handwritten fixture output ${i}`, humanPass = i < 30;
    return { id: `fixture-${i}`, input, candidateOutput, humanPass,
      judgment: { source: 'fixture', pass: humanPass, agreement: true, rubricId: exampleRubric.id, judgeFingerprint: fingerprint, inputSha256: digest(input), candidateSha256: digest(candidateOutput) } };
  });
}
export const exampleCases = [{ id: 'example-workflow', source: 'fixture', prompt: DEMO_PROMPT, l1Assertions: DEMO_ASSERTIONS }];
