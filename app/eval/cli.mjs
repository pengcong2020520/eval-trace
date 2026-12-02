import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fail, nonempty } from './validation.mjs';

export async function readJson(filename) {
  nonempty(filename, 'input file', 2048);
  try { return JSON.parse(await readFile(filename, 'utf8')); } catch { fail('EVAL_INPUT_READ_FAILED'); }
}
export async function report(data, filename, consoleValue = data) {
  if (filename) { await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, JSON.stringify(data, null, 2) + '\n'); }
  console.log(JSON.stringify(consoleValue, null, 2));
}
export function liveApplicationConfig() {
  return { baseUrl: process.env.EVAL_APP_URL, slotPassword: process.env.EVAL_SLOT_PASSWORD,
    resetSecret: process.env.AGENT_EVAL_RESET_SECRET, variant: process.env.EVAL_AGENT_VARIANT };
}
export function liveJudgeConfig() {
  return { baseUrl: process.env.EVAL_JUDGE_URL, apiKey: process.env.EVAL_JUDGE_API_KEY,
    model: process.env.EVAL_JUDGE_MODEL, modelRevision: process.env.EVAL_JUDGE_MODEL_REVISION,
    revisionPolicy: process.env.EVAL_JUDGE_REVISION_POLICY || 'response-revision', catalogBaseUrl: process.env.EVAL_JUDGE_CATALOG_BASE_URL,
    trustedGatewayBaseUrl: process.env.AGENT_GATEWAY_URL, billingProvider: process.env.MODEL_BILLING_PROVIDER };
}
export function cliFailure(error) { console.error(error.code || 'EVAL_COMMAND_FAILED'); process.exitCode = 1; }
