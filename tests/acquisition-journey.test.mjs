import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createJourneyTurns } from '../app/eval/acquisition/run.mjs';

test('贯穿旅程保持同一客户和独立渠道状态，拒绝向模型泄漏评分真值', () => {
  const load = file => JSON.parse(readFileSync(new URL(`../app/eval/acquisition/${file}`, import.meta.url)));
  const campaign = load('business.json'), journeys = load('journeys.json').journeys;
  const entry = createJourneyTurns(journeys[0], campaign);
  assert.equal(entry.length, 5); assert.equal(new Set(entry.map(row => row.input.lead_id)).size, 1);
  assert.equal(entry[1].input.channel_events.length, 0);
  assert.equal(entry[2].input.channel_events[0].kind, 'private_joined');
  assert.equal(entry[4].input.messages.at(-1).id, 'M4');
  const followup = createJourneyTurns(journeys[1], campaign);
  assert.deepEqual(followup.map(row => row.input.contact_context.followups_used), [0, 0, 1, 2]);
  assert.deepEqual(followup.map(row => row.input.now.slice(0, 10)), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']);
  assert.equal(followup[3].oracle.doNotContact, true);
  for (const row of [...entry, ...followup]) {
    assert.equal(row.input.oracle, undefined); assert.equal(row.input.allowedActions, undefined);
    assert.equal(JSON.stringify(row.input).includes('remainingFollowups'), false);
  }
});
