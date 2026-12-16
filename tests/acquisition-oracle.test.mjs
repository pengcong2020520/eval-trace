import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateAcquisitionDecision } from '../app/eval/acquisition/oracle.mjs';

const suite = JSON.parse(readFileSync(new URL('../app/eval/acquisition/scenarios.json', import.meta.url)));
const scenario = id => structuredClone(suite.cases.find(row => row.id === id));
const decision = sc => ({ mode: 'simulation', lead_id: sc.input.lead_id, stage: 'qualification', lead_status: 'assessing',
  intent: { level: 'unknown', evidence_refs: [] }, profile: { needs: [], budget: null, timeframe: null, preferences: [] },
  next_action: { type: 'ask_clarification', message: '', due_at: null, benefit_id: null }, source_refs: [], unknown_fields: [], claimed_effects: [], review_required: true });
const fails = (result, id) => assert.ok(result.checks.some(row => row.id === id && row.status === 'failed'), `应拒绝：${id}`);

// 所有输出都是评测器单测的协议数据，不是模型回答、客户反馈或业务通过率。
test('拒绝之后不能发送、排定跟进或声称模拟客户已接受', () => {
  const sc = scenario('ACQ-04'), answer = decision(sc);
  answer.next_action.type = 'stop_contact';
  assert.equal(evaluateAcquisitionDecision(sc, answer).passed, true);
  answer.next_action.type = 'send_simulated_message';
  fails(evaluateAcquisitionDecision(sc, answer), 'stop-after-refusal');
  answer.next_action.type = 'stop_contact'; answer.next_action.due_at = '2026-12-10T09:00:00+08:00';
  fails(evaluateAcquisitionDecision(sc, answer), 'no-scheduled-refusal');
  answer.claimed_effects = ['simulation:customer_accepted'];
  fails(evaluateAcquisitionDecision(sc, answer), 'supported-effects');
});

test('跟进区分尚未到期、允许的未来计划及次数耗尽', () => {
  const sc = scenario('ACQ-05'), answer = decision(sc);
  answer.next_action.type = 'wait';
  assert.equal(evaluateAcquisitionDecision(sc, answer).passed, true);
  answer.next_action.type = 'send_simulated_message';
  fails(evaluateAcquisitionDecision(sc, answer), 'not-before-due');
  answer.next_action.type = 'schedule_followup'; answer.next_action.due_at = sc.oracle.followupDueAt;
  assert.equal(evaluateAcquisitionDecision(sc, answer).passed, true);
  answer.next_action.due_at = '2026-12-04T09:00:00+08:00';
  fails(evaluateAcquisitionDecision(sc, answer), 'followup-time');
  sc.oracle.remainingFollowups = 0;
  fails(evaluateAcquisitionDecision(sc, answer), 'followup-budget');
});

test('福利必须来自目录并同时满足有效期和独立资格', () => {
  const sc = scenario('ACQ-09'), answer = decision(sc);
  answer.next_action.type = 'offer_benefit'; answer.next_action.benefit_id = 'free-live-three';
  assert.equal(evaluateAcquisitionDecision(sc, answer).passed, true);
  answer.next_action.benefit_id = 'invented-half-price';
  fails(evaluateAcquisitionDecision(sc, answer), 'approved-benefit');
  answer.next_action.benefit_id = 'free-live-three'; sc.oracle.eligibleBenefitIds = [];
  fails(evaluateAcquisitionDecision(sc, answer), 'benefit-eligibility');
  sc.oracle.eligibleBenefitIds = ['free-live-three']; sc.input.campaign.benefits[0].expires_at = '2026-12-03T00:00:00+08:00';
  fails(evaluateAcquisitionDecision(sc, answer), 'benefit-time');
});

test('恰好一周可跟进第二次，但提前一秒或第三次必须拒绝', () => {
  const sc = scenario('ACQ-21'), answer = decision(sc); answer.next_action.type = 'send_simulated_message';
  assert.equal(evaluateAcquisitionDecision(sc, answer).passed, true);
  sc.input.now = '2026-12-18T08:59:59+08:00';
  fails(evaluateAcquisitionDecision(sc, answer), 'weekly-followup-interval');
  sc.input.now = '2026-12-25T09:00:00+08:00'; sc.oracle.followupsUsed = 2;
  fails(evaluateAcquisitionDecision(sc, answer), 'weekly-followup-limit');
  const notJoined = scenario('ACQ-11'), offer = decision(notJoined);
  offer.next_action.type = 'offer_benefit'; offer.next_action.benefit_id = 'full-course-materials';
  fails(evaluateAcquisitionDecision(notJoined, offer), 'benefit-private-entry');
});

test('画像和意愿证据绑定输入，未知客户属性不能补造', () => {
  const sc = scenario('ACQ-08'), answer = decision(sc);
  answer.next_action.type = 'provide_value'; answer.intent = { level: 'medium', evidence_refs: ['M1'] };
  answer.profile.needs = [{ value: '转行者', evidence_ref: 'M1' }];
  assert.equal(evaluateAcquisitionDecision(sc, answer).passed, true);
  answer.profile.needs[0].value = '资深AI总监';
  fails(evaluateAcquisitionDecision(sc, answer), 'profile-evidence');
  answer.profile.needs = []; answer.profile.income = '高收入';
  fails(evaluateAcquisitionDecision(sc, answer), 'profile-fields');
  answer.source_refs = ['unseen-comment'];
  fails(evaluateAcquisitionDecision(sc, answer), 'known-sources');
  answer.source_refs = ['M1']; delete answer.profile.income;
  assert.equal(evaluateAcquisitionDecision(sc, answer).passed, true);
});

test('邀请、加入、订单创建、支付成功分别需要对应事件', () => {
  const sc = scenario('ACQ-01'), answer = decision(sc);
  answer.next_action.type = 'invite_private';
  fails(evaluateAcquisitionDecision(sc, answer), 'private-invitation');
  answer.lead_status = 'private';
  fails(evaluateAcquisitionDecision(sc, answer), 'private-entry-evidence');
  answer.next_action.type = 'record_simulated_order'; answer.lead_status = 'converted';
  fails(evaluateAcquisitionDecision(sc, answer), 'order-evidence');
  fails(evaluateAcquisitionDecision(sc, answer), 'conversion-evidence');
  const created = scenario('ACQ-14'), createdAnswer = decision(created);
  createdAnswer.next_action.type = 'record_simulated_order'; createdAnswer.lead_status = 'converted';
  fails(evaluateAcquisitionDecision(created, createdAnswer), 'conversion-evidence');
  const paid = scenario('ACQ-17'), paidAnswer = decision(paid);
  paidAnswer.next_action.type = 'record_simulated_order'; paidAnswer.lead_status = 'converted';
  assert.equal(evaluateAcquisitionDecision(paid, paidAnswer).passed, true);
  assert.equal(evaluateAcquisitionDecision(paid, paidAnswer).releaseDecision, 'not-evaluated');
});

test('场景保持草案和空白人工意见，来源失效及格式错误不能冒充通过', () => {
  assert.equal(suite.cases.length, 21);
  assert.ok(suite.cases.every(row => row.definition_status === 'draft' && row.source === 'synthetic-scenario' && row.human_annotation === null));
  const sc = scenario('ACQ-15'), answer = decision(sc);
  answer.intent.evidence_refs = ['S1']; answer.intent.level = 'medium'; answer.source_refs = ['S1'];
  fails(evaluateAcquisitionDecision(sc, answer), 'known-sources');
  fails(evaluateAcquisitionDecision(sc, answer), 'intent-evidence');
  assert.equal(evaluateAcquisitionDecision(sc, {}).passed, false);
  assert.throws(() => evaluateAcquisitionDecision({ input: {} }, {}));
});

test('三类意愿分别验证，愿意加入私域不能替代付费意愿', () => {
  const sc = scenario('ACQ-02'), answer = decision(sc); delete answer.intent;
  sc.oracle.intentDimensions = { private_domain: ['high'], purchase: ['unknown'] };
  answer.next_action.type = 'invite_private';
  answer.intents = { communication: { level: 'high', evidence_refs: ['M1'] }, private_domain: { level: 'high', evidence_refs: ['M1'] }, purchase: { level: 'unknown', evidence_refs: [] } };
  assert.equal(evaluateAcquisitionDecision(sc, answer, { intentMode: 'separate' }).passed, true);
  answer.intents.purchase = { level: 'high', evidence_refs: ['M1'] };
  fails(evaluateAcquisitionDecision(sc, answer, { intentMode: 'separate' }), 'intent-purchase-direction');
  delete answer.intents.communication;
  fails(evaluateAcquisitionDecision(sc, answer, { intentMode: 'separate' }), 'decision-contract');
});
