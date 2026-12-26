import { createHash } from 'node:crypto';

const text = (s) => typeof s === 'string' && Boolean(s.trim());
function requireValue(value) {
  if (!value) throw Object.assign(new Error('Invalid replay scenario'), { code: 'SCENARIO_INVALID' });
}

// Only fields intended for the sample editor are exposed by /demo-scenario.
// Reference digests are computed from the bytes the editor will actually send.
export function scenarioFromData(data) {
  if (data == null) return null;
  const { prompt, revision = '', attachments = [], regressionExample } = data;
  requireValue(text(prompt) && typeof revision === 'string' && Array.isArray(attachments));
  const files = attachments.map((file) => {
    requireValue(text(file?.path) && typeof file.content === 'string');
    const sha256 = createHash('sha256').update(file.content).digest('hex');
    requireValue(file.sha256 === undefined || file.sha256 === sha256);
    return { path: file.path, content: file.content, sha256 };
  });
  const scenario = { prompt, revision, attachments: files };
  if (regressionExample !== undefined) {
    const { failedOutput, correctedOutput, assertions } = regressionExample ?? {};
    for (const output of [failedOutput, correctedOutput]) requireValue(text(output?.zh) && text(output?.en));
    requireValue(assertions && typeof assertions === 'object' && !Array.isArray(assertions));
    const labels = ({ zh, en }) => ({ zh, en });
    scenario.regressionExample = {
      failedOutput: labels(failedOutput),
      correctedOutput: labels(correctedOutput),
      assertions: structuredClone(assertions),
    };
  }
  return scenario;
}
