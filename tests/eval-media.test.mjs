import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDataset } from '../app/eval/dataset.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { digest } from '../app/eval/validation.mjs';
import { imageAttachment, png } from './fixtures/media.mjs';
import { MAX_IMAGE_BYTES } from '../app/runtime/media.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';

const row = (attachments) => ({ id: 'synthetic-image-protocol', prompt: 'Describe this test image.', source: 'human-reviewed',
  review: { source: 'human-review', reviewerId: 'synthetic-protocol-reviewer-not-human-gold', reviewedAt: '2026-12-01T00:00:00Z' },
  l1Assertions: { expectedStatus: 'completed', mustInclude: ['Fixture'] }, attachments });
const textAttachment = { path: 'inputs/uploads/中文说明.txt', content: 'Synthetic protocol text reference', sha256: digest('Synthetic protocol text reference') };

test('dataset normalizes image bytes and Chinese text paths using the application media contract', () => {
  const image = imageAttachment(png(), '中文截图.png');
  const [sc] = validateDataset([row([image,textAttachment])], { mode: 'live' });
  assert.deepEqual(sc.attachments, [image,textAttachment]);
  assert.equal(sc.attachments[0].bytes, undefined);
  assert.throws(() => validateDataset([row([image, image])]), { code: 'ATTACHMENT_DUPLICATE' });
  assert.throws(() => validateDataset([row(Array(5).fill(image))]), { code: 'EVAL_DATASET_INVALID' });
  assert.throws(() => validateDataset([row([{ ...image, path: 'inputs/uploads/../中文截图.png' }])]), { code: 'EVAL_DATASET_ATTACHMENT_INVALID' });
  assert.throws(() => validateDataset([row([{ ...image, path: 'inputs/uploads/中文:截图.png' }])]), { code: 'ATTACHMENT_PATH_REJECTED' });
  assert.throws(() => validateDataset([row([{ ...image, sha256: '0'.repeat(64) }])]), { code: 'ATTACHMENT_CHANGED' });
  assert.throws(() => validateDataset([row([{ ...image, base64Content: '%%%' }])]), { code: 'IMAGE_ENCODING_INVALID' });
  assert.throws(() => validateDataset([row([{ ...image, mime: 'image/jpeg' }])]), { code: 'EVAL_DATASET_ATTACHMENT_INVALID' });
  assert.throws(() => validateDataset([row([{ ...image, path: 'inputs/uploads/图片.jpg', mime: 'image/jpeg' }])]), { code: 'IMAGE_MIME_MISMATCH' });
  assert.throws(() => validateDataset([row([{ ...image, base64Content: Buffer.alloc(MAX_IMAGE_BYTES + 1).toString('base64') }])]), { code: 'IMAGE_SIZE_REJECTED' });
  assert.throws(() => validateDataset([row([{ ...image, path: 'inputs/uploads/伪装.txt' }])]), { code: 'EVAL_DATASET_ATTACHMENT_INVALID' });
  assert.throws(() => validateDataset([row([{ ...textAttachment, content: 'nul\0byte', sha256: digest('nul\0byte') }])]), { code: 'EVAL_DATASET_ATTACHMENT_INVALID' });
});

function mediaProtocol({ changedImage = false, wrongUploadHash = false } = {}) {
  const uploads = [], calls = [], files = new Map(); let taskId;
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url), route = parsed.pathname;
    const json = options.headers?.['content-type'] === 'application/json' ? JSON.parse(options.body) : {};
    calls.push({ route, method: options.method || 'GET' });
    let data;
    if (route === '/health') data = { mode: 'native', capabilities: { evalLease: true, evalReset: true } };
    else if (route === '/auth/login') data = { token: 'synthetic-protocol-auth' };
    else if (route === '/eval/lease') data = { leaseId: json.leaseId, expiresAt: Date.now() + 60000 };
    else if (route === '/sessions') data = { id: 'synthetic-protocol-session' };
    else if (route === '/workspace/files') {
      const filepath = parsed.searchParams.get('path'), bytes = Buffer.from(options.body);
      assert.equal(options.headers['content-type'], filepath.endsWith('.png') ? 'image/png' : 'text/plain');
      const sha256 = digest(bytes.toString('base64'));
      uploads.push({ path:filepath, bytes });
      const image = row([imageAttachment(png(), '中文截图.png')]).attachments[0];
      files.set(filepath, filepath.endsWith('.png') ? image : textAttachment);
      data = { sha256: wrongUploadHash ? sha256 : files.get(filepath).sha256 };
    } else if (route === '/messages') { taskId=json.clientMessageId; assert.deepEqual(json.attachments.map(a=>a.path),['inputs/uploads/中文截图.png','inputs/uploads/中文说明.txt']); data={accepted:true}; }
    else if (route === '/state') data = { queue:{jobs:[{id:taskId,status:'completed',text:'# Fixture',artifacts:[]}]},session:{turns:[{taskId,elapsedMs:1,tools:[],usage:{inputTokens:0,outputTokens:0,estimatedCost:0,currency:'CNY',source:'native-protocol-fixture'}}]} };
    else if(route==='/workspace/read') { data=files.get(parsed.searchParams.get('path')); if(changedImage&&data?.kind==='image')data={...data,base64Content:png(3,2).toString('base64')}; }
    else data={accepted:true};
    return new Response(JSON.stringify(data), {headers:{'content-type':'application/json'}});
  };
  return { fetchImpl,uploads,calls };
}
const options = (fetchImpl) => ({ baseUrl:'http://synthetic-media-protocol.invalid', dataset:[row([imageAttachment(png(),'中文截图.png'),textAttachment])], mode:'live',
  slotPassword:'synthetic-protocol-password',resetSecret:'synthetic-protocol-reset-secret',variant:'synthetic-variant',fetchImpl,repeat:3,k:3 });

test('three native-protocol image trials upload exact binary bytes and keep fixture usage ineligible for live quality', async () => {
  const fixture=mediaProtocol(), result=await runEvaluation(options(fixture.fetchImpl));
  assert.equal(result.sampleCount,3);assert.equal(result.liveEvidenceComplete,false);assert.equal(result.passed,0);
  assert.deepEqual(result.results[0].trials.map(t=>t.failures),Array(3).fill(['EVAL_LIVE_USAGE_REQUIRED']));
  assert.equal(fixture.uploads.length,6);
  assert.deepEqual(fixture.uploads.filter(u=>u.path.endsWith('.png')).map(u=>u.bytes),Array(3).fill(png()));
  assert.equal(fixture.calls.filter(c=>c.route==='/eval/reset-workspace').length,3);
  assert.equal(fixture.calls.filter(c=>c.route==='/eval/lease'&&c.method==='DELETE').length,3);
});

test('image immutable bytes and upload hashes are checked before a live verdict', async () => {
  for(const [override,code] of [[{changedImage:true},'EVAL_READONLY_BREACH'],[{wrongUploadHash:true},'EVAL_UPLOAD_HASH_MISMATCH']]){
    const fixture=mediaProtocol(override),result=await runEvaluation({...options(fixture.fetchImpl),repeat:1,k:1});
    assert.deepEqual(result.results[0].trials[0].failures,[code]);assert.equal(result.liveEvidenceComplete,false);
  }
});

test('native-protocol application HTTP accepts image repetitions and captures immutable images for every step', async (t) => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'eval-native-image-http-')),seen=[];
  const provider={mode:'native',supportsImages:true,evidenceMode:'protocol-fixture',availableVariants:['synthetic-variant'],
    async generate(input){seen.push(input.attachments);return{text:'# Fixture answer',tools:[{name:'skill_read',skillName:'spec-writer',status:'completed'}],
      usage:{inputTokens:0,outputTokens:0,estimatedCost:0,currency:'CNY',source:'native-protocol-fixture'}};},async close(){}};
  const app=createApplication({dataDir:dir,provider,allowDemoAccounts:true,evalResetSecret:'synthetic-protocol-reset-secret',evaluationJobs:null});await app.listen();
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
  const image=imageAttachment(png(),'中文截图.png'),result=await runEvaluation({...options(fetch),baseUrl:app.baseUrl,slotPassword:'local-demo',resetSecret:'synthetic-protocol-reset-secret'});
  assert.equal(result.sampleCount,3);assert.equal(result.liveEvidenceComplete,false);
  assert.deepEqual(result.results[0].trials.map(trial=>trial.failures),Array(3).fill(['EVAL_LIVE_USAGE_REQUIRED']));
  assert.equal(seen.length,6);for(const attachments of seen){assert.deepEqual(attachments[0],image);assert.deepEqual(attachments[1],textAttachment);}
});
