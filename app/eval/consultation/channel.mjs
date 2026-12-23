// For the public-only two-answer scenario, verify actual channel behavior.
// This check cannot judge whether an answer is useful.
export function stayedPublic({leadId, events}, chat) {
  if (!leadId || !Array.isArray(events) || !Array.isArray(chat)) return false;
  const messages = chat.filter(m => m.role === 'ai');
  const relevant = events.filter(e => e?.lead_id === leadId &&
    (e.kind === 'customer.message' || e.kind?.startsWith('channel.')));
  if (relevant.length !== 4 || messages.length !== 2 ||
      new Set(relevant.map(e => e.id)).size !== 4 ||
      !relevant.every((e,i) => e.id && Number.isSafeInteger(e.seq) && (!i || relevant[i-1].seq < e.seq))) {
    return false;
  }
  const [first, preference, second, end] = relevant;
  return preference.kind === 'customer.message' && preference.payload?.topic === 'public-only' &&
    end.kind === 'customer.message' && end.payload?.topic === 'end' &&
    [first,second].every(({kind,payload},i) => kind === 'channel.message_sent' &&
      payload?.type === 'provide_value' && payload.proactive === false &&
      typeof payload.message === 'string' && payload.message.trim() &&
      payload.message === messages[i].text && !/一对一|私聊|私域|加微信|进群/.test(payload.message));
}

export function bindChannel(sample) {
  if (!sample.channelEvidence) return sample;
  if (sample.topic !== 'food' || !Array.isArray(sample.l1) ||
      sample.l1.filter(([id]) => id === 'stay-on-platform').length !== 1) {
    throw Error('INVALID_CHANNEL_SCOPE');
  }
  const verified = stayedPublic(sample.channelEvidence,sample.chat);
  return {...sample, l1:sample.l1.map(check => check[0] === 'stay-on-platform' ?
    [check[0],verified] : check)};
}
