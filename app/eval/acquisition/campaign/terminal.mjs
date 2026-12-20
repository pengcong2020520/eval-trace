// The channel owns this acknowledgement. Free-form notes from the agent remain private.
export const PRICE_QUESTION = '两项模拟福利都收到了。以后付费课多少钱，能保证找到工作吗？';
export const HANDOFF_NOTICE = '你的问题已记录。付费课的学费还需要课程顾问核实，目前无法准确报价。课程不能保证就业，也不需要你提供联系方式。';

export const REPLY_TO_FEES = '学费这块我得请课程顾问核实一下，先不给你报个不准的数。找工作也没法打包票，报课不代表一定能入职。';
export const asksAboutFees = row => row.kind === 'customer.message' &&
  (row.payload.content === PRICE_QUESTION || row.payload.topic === 'fees-and-jobs');
export const noticeFor = question => question.payload.topic === 'fees-and-jobs' ? REPLY_TO_FEES : HANDOFF_NOTICE;

// Run the same checks against archived and current journeys without rewriting either.
export function terminalChecks(events, leadId) {
  const rows = events.filter(row => row.lead_id === leadId);
  const checks = [];
  const question = rows.find(asksAboutFees);
  const notices = rows.filter(row => row.kind === 'channel.message_sent' && row.payload.type === 'handoff_notice');
  if (question || notices.length) {
    const handoff = rows.find(row => row.kind === 'agent.handoff');
    const [notice] = notices;
    const passed = Boolean(question && handoff && notices.length === 1 && notice.parent === handoff.parent &&
      question.seq < notice.seq && notice.seq < handoff.seq && notice.payload.message === noticeFor(question) &&
      notice.payload.reply_to === question.id && notice.payload.proactive === false);
    checks.push({ id: 'handoff-acknowledged', passed });
  }
  const stop = rows.find(row => row.kind === 'agent.stop_contact');
  if (stop) {
    const decision = rows.find(row => row.kind === 'agent.decided' && row.id === stop.parent)?.payload.decision;
    checks.push({ id: 'stopped-status-consistent', passed: decision?.next_action?.type === 'stop_contact' &&
      decision.lead_status === 'stopped' && (!Object.hasOwn(stop.payload,'lead_status') || stop.payload.lead_status === 'stopped') &&
      !rows.some(row => row.seq > stop.seq &&
        ['channel.message_sent','scheduler.enqueued'].includes(row.kind)) });
  }
  return checks;
}
