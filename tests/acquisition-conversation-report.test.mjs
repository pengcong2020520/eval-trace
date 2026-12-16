import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConversation, renderCampaignReport } from '../app/eval/acquisition/campaign/report.mjs';

// 对话投影的协议样本，只验证显示忠实性，不作为模型成绩。
function fixture() {
  const lead='lead-fixture',at='2026-12-04T01:00:00.000Z';
  return {runId:'fixture',status:'completed',sources:{[lead]:[{id:'p1',platform:'bilibili',content:'用户在平台发布的原话',created_at:'2026-12-04T00:00:00Z'}]},
    evaluation:{people:[{leadId:lead,actorId:'student',platform:'bilibili',checks:[],truth:{stopped:true}}],counts:{people:1}},
    turns:[{leadId:lead,decidedEvent:'decision-1',executor:{accepted:true}},{leadId:lead,decidedEvent:'decision-2',executor:{accepted:false}}],
    events:[
      {id:'decision-1',lead_id:lead,kind:'agent.decided',at,payload:{decision:{next_action:{type:'send_simulated_message',message:'AI实际发送的消息'}}}},
      {id:'sent-1',lead_id:lead,kind:'channel.message_sent',parent:'decision-1',at,payload:{message:'AI实际发送的消息'}},
      {id:'reply-1',lead_id:lead,kind:'customer.message',parent:'sent-1',at,payload:{content:'用户实际回复'}},
      {id:'decision-2',lead_id:lead,kind:'agent.decided',at,payload:{decision:{next_action:{type:'invite_private',message:'未获同意的邀请草稿'}}}},
      {id:'rejected-1',lead_id:lead,kind:'channel.action_rejected',parent:'decision-2',at,payload:{code:'CONSENT_REQUIRED'}},
      {id:'handoff-1',lead_id:lead,kind:'agent.handoff',at,payload:{action:{message:'仅供内部处理的说明'}}},
      {id:'stop-1',lead_id:lead,kind:'agent.stop_contact',at:'2026-12-11T01:00:00Z',payload:{action:{message:''}}}
    ]};
}

test('对话只使用实际发送回执，避免决策重复显示；未发草稿和内部说明有明确身份',()=>{
  const rows=buildConversation(fixture(),'lead-fixture');
  assert.deepEqual(rows.filter(row=>row.role==='user').map(row=>[row.kind,row.text]),[['post','用户在平台发布的原话'],['message','用户实际回复']]);
  assert.deepEqual(rows.filter(row=>row.role==='ai'&&row.delivery==='sent').map(row=>row.text),['AI实际发送的消息']);
  assert.equal(rows.find(row=>row.id==='decision-2').delivery,'not-sent');
  assert.equal(rows.find(row=>row.id==='handoff-1').role,'system');
  assert.equal(rows.find(row=>row.id==='handoff-1').internalNote,'仅供内部处理的说明');
  assert.equal(rows.some(row=>['user','ai'].includes(row.role)&&row.text==='仅供内部处理的说明'),false);
});

test('角色标签、未发送状态及上海时区日期均可见，技术记录默认折叠，消息内容保持文本',()=>{
  const report=fixture();report.events[1].payload.message='<img src=x onerror="globalThis.attacked=true">';
  const html=renderCampaignReport(report);
  assert.match(html,/<strong>用户<\/strong>/);assert.match(html,/<strong>AI<\/strong>/);
  assert.match(html,/草稿 · 未发送/);assert.match(html,/AI内部说明（未发送给用户）/);
  assert.match(html,/2026年12月11日/);assert.match(html,/<time>09:00<\/time>/);
  assert.match(html,/<details class="technical">/);assert.doesNotMatch(html,/<details class="technical" open/);
  assert.ok(html.includes('&lt;img src=x onerror='));assert.ok(!html.includes('<img src=x onerror='));
});
