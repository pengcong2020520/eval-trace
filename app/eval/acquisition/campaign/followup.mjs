// Compare only actual outbound messages. A draft or a customer's quote
// is not evidence that the agent already sent the same advice.
function cleaned(text) {
  return String(text || '').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
}
function trigrams(text) {
  return new Set(Array.from({length:Math.max(text.length-2,0)},(_,i)=>text.slice(i,i+3)));
}
export function repeated(a,b) {
  const x = cleaned(a), y = cleaned(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (Math.min(x.length,y.length)<10) return false;
  const left = trigrams(x), right = trigrams(y);
  let same = 0;
  for (const token of left) if (right.has(token)) same++;
  return 2*same/(left.size+right.size) >= 0.62;
}
export function followupRisk(message, history) {
  if (/[?？]|要不要|想(?:先)?了解哪|方便.{0,6}(聊聊|回一下)|(?:吗|么|呢)[~～。！! ]*$/.test(message))
    return 'FOLLOWUP_QUESTION';
  if (history.some(h=>h.kind==='message_sent' && repeated(message,h.message)))
    return 'FOLLOWUP_REPEATED';
  return null;
}

// Versions before 0.4.3 are retained for controlled historical comparisons.
export function guardEnabled(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [,major,minor,patch] = match.map(Number);
  return major>0 || minor>4 || (minor===4 && patch>=3);
}
