// Reproducible handwritten protocol fixtures. This script never contacts a model.
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { buildReplayRequest, defaultTapeDir } from '../runtime/replay-request.mjs';
import { computeRequestFingerprint } from '../scripts/replay-tap.mjs';
import { DEMO_PROMPT, DEMO_REVISION, DEMO_ATTACHMENTS } from './scenario.mjs';

await mkdir(defaultTapeDir, { recursive: true });
let count = 0;
for (const attachments of [[], DEMO_ATTACHMENTS]) {
  for (const step of ['outline', 'final']) {
    for (const revision of ['', DEMO_REVISION]) {
      const request = await buildReplayRequest({ prompt: DEMO_PROMPT, step, revision, attachments });
      const fingerprint = computeRequestFingerprint(request);
      const text = `${step === 'outline' ? '# 批量导入方案大纲' : '# 批量导入方案终稿'}\n\n## 范围\n单次上限 500 个，去重采用 SHA-256。旧稿的 100 个已废弃。Word 支持移至二期。\n\n## 交付\n${step === 'outline' ? '请审阅大纲，确认后生成终稿。' : '按确认后的范围实施、验证并交付。'}\n\n## 风险\n${revision ? '发布前演练灰度回滚；单文件超过 20MB 时跳过并发出告警。' : '上线前核对容量、失败处理与权限。'}\n\n## 待确认\n创建时间保留策略待确认，当前材料没有最终结论。\n`;
      const evidence = [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed', sha256: createHash('sha256').update(request.instructions).digest('hex') }];
      const response = { status: 'completed', model: 'handwritten-protocol-fixture', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], protocolEvidence: { tools: evidence } };
      const events = [
        { type: 'response.output_text.delta', delta: text.slice(0, 47) },
        { type: 'response.output_text.delta', delta: text.slice(47) },
        { type: 'response.completed', response },
      ];
      const bytes = Buffer.from(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
      const chunks = [bytes.subarray(0, 63), bytes.subarray(63, 101), bytes.subarray(101)];
      await writeFile(new URL(`${fingerprint}.json`, defaultTapeDir), JSON.stringify({
        schemaVersion: 1, fingerprint, request,
        provenance: { kind: 'handwritten-protocol-fixture', liveModel: false, created: '2026-12-01', purpose: 'Deterministic workflow contract; does not measure model quality.' },
        responseSha256: createHash('sha256').update(bytes).digest('hex'), chunksBase64: chunks.map((c) => c.toString('base64')),
      }, null, 2) + '\n');
      count++;
    }
  }
}
console.log(`Built ${count} handwritten protocol tapes; model API calls: 0.`);
