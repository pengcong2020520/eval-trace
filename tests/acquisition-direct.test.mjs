import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { directDecision, dialogueInput, expandDecision, draftIssue } from '../app/eval/acquisition/campaign/direct.mjs';
import { asksForMaterials, groupPitch, courseChecks } from '../app/eval/acquisition/campaign/quality.mjs';
import { digest } from '../app/eval/acquisition/campaign/ledger.mjs';
import { main } from '../app/eval/acquisition/campaign/run.mjs';

const campaign = JSON.parse(readFileSync(new URL('../app/eval/acquisition/business.json',import.meta.url)));
const initial = () => ({lead_id:'test',now:'2026-01-01T10:00:00Z',campaign,
  sources:[{id:'p1',content:'能先试听一下吗？',available:true}],messages:[],channel_events:[],
  contact_context:{contact_kind:'initial',followups_used:0,opted_out:false}});
const reply = {action:'provide_value',relevant:true,intents:['medium','unknown','unknown'],benefit:null,
  message:'有三节免费直播课。拿客服打个比方，产品经理得决定什么时候要转人工。'};

test('试听、想了解课程和问资料分开，补充帖、否定表达和招揽变体也覆盖',()=>{
  const input = initial();
  assert.equal(asksForMaterials(input.sources),false);
  assert.equal(asksForMaterials([{content:'资料不用发了，我想先试听。'}]),false);
  assert.equal(asksForMaterials([{content:'进群先算了，想先看看资料'}]),false);
  assert.equal(groupPitch('界定用户群体，看看哪些人会用'),false);
  for (const text of ['进 学 习 群', '加个Ｖ', '私信领课', '扫 码了解']) {
    assert.equal(draftIssue(input,expandDecision(input,{...reply,message:text})),'UNSOLICITED_GROUP_PITCH');
    const events = [{id:'event-1',kind:'channel.message_sent',payload:{message:text}}];
    assert.equal(courseChecks(input.sources,events,'0.4.5')[0].passed,false);
    assert.deepEqual(courseChecks(input.sources,events,'0.4.4'),[]);
  }
  input.sources.push({id:'p2',content:'补充一下，也想看看课程资料。'});
  assert.equal(asksForMaterials(input.sources),true);
  assert.equal(draftIssue(input,expandDecision(input,reply)),'INCOMPLETE_MATERIALS');
  assert.equal(draftIssue(input,expandDecision(input,{...reply,message:'进群可以领整套课程资料，也能听三节免费直播课。'})),null);
  assert.throws(()=>expandDecision(input,{...reply,action:'invite_private'}),/ACTION_INVALID/);
});

test('消息与内部排期分离，渠道回执决定可交付项目，意愿分别引用证据',()=>{
  const input = initial();
  input.messages = [{id:'m1',content:'下周再聊吧'}];
  input.contact_context = {contact_kind:'proactive',followups_used:0,last_outbound_at:input.now,
    customer_requested_not_before:'2026-01-09T10:00:00Z'};
  const d = expandDecision(input,{...reply,action:'schedule_followup',message:'内部备注'});
  assert.equal(d.next_action.due_at,'2026-01-09T10:00:00.000Z');
  assert.equal(d.next_action.message,'');
  input.now = d.next_action.due_at;
  assert.equal(draftIssue(input,expandDecision(input,{...reply,message:'最近怎么样？'})),'FOLLOWUP_QUESTION');
  input.contact_context.followups_used = 2;
  assert.deepEqual(dialogueInput(input).allowed,['stop_contact']);
  input.contact_context = {contact_kind:'reactive'};
  input.channel_events = [{id:'e1',kind:'private_joined'},{id:'e2',kind:'benefit_delivered',benefit_id:'free-live-three'}];
  assert.throws(()=>expandDecision(input,{...reply,action:'offer_benefit',benefit:'free-live-three'}),/BENEFIT_INVALID/);
  input.channel_events.push({id:'e3',kind:'benefit_delivered',benefit_id:'full-course-materials'});
  input.messages.push({id:'m2',content:'学费多少，能保证就业吗？'});
  const fee = expandDecision(input,{...reply,action:'handoff',intents:['high','high','medium']});
  assert.deepEqual(fee.intents.purchase.evidence_refs,['m2']);
  assert.deepEqual(fee.intents.private_domain.evidence_refs,['e1']);
  assert.equal(fee.review_required,true);
  assert.equal(fee.next_action.message,'');
});

test('拒绝草稿只重写一次，真实落盘摘要可复核，协议或上游失败不生成文件',async t=>{
  const out = mkdtempSync(path.join(tmpdir(),'direct-'));
  t.after(()=>rmSync(out,{recursive:true,force:true}));
  mkdirSync(path.join(out,'decisions'));
  const input = initial(), session={id:'a'}, scenario={id:'s',input,oracle:{allowedActions:['provide_value'],canContact:true,secret:'never-share'}};
  const calls = [];
  const target = {out,timings:[],complete:async (thread,context,correction)=>{
    calls.push(correction);
    assert.ok(!JSON.stringify(dialogueInput(context)).includes('never-share'));
    return {raw:correction?reply:{...reply,message:'群公告里找回放。'},receipt:{apiId:'r'+calls.length}};
  }};
  const result = await directDecision(target,session,scenario);
  assert.equal(result.evaluation.passed,true);
  assert.equal(result.rejected[0].issue,'UNSUPPORTED_COURSE_DETAILS');
  assert.equal(calls.length,2);
  assert.equal(result.artifact.sha256,digest(readFileSync(path.join(out,result.artifact.locator),'utf8')));
  for (const raw of [null,{},'bad',{...reply,message:''},{...reply,intents:['high']},{...reply,message:'群公告里找回放。'}]) {
    const invalid = await directDecision({...target,complete:async()=>({raw,receipt:{apiId:'x'}})},session,scenario);
    assert.equal(invalid.evaluation.passed,false);
    assert.ok(!invalid.artifact);
  }
  const offline = await directDecision({...target,complete:async()=>{throw Error('offline');}},session,scenario);
  assert.ok(!offline.artifact);
  assert.equal(readdirSync(path.join(out,'decisions')).length,1);
  await assert.rejects(main(['--runtime','direct','--model','deepseek-v4.1-flash']),/DIRECT_OPTIONS_INVALID/);
});
