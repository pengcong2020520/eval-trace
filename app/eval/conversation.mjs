// Both trial paths accept only visible, complete text. In particular, an
// assistant reply is data from a preceding turn, never a system instruction.
export const validText=value=>typeof value==='string' && !!value.trim() &&
  !/\[REDACTED|\[BINARY_OMITTED\]|\[CIRCULAR\]|inline_image_sha256:/.test(value);

export function validHistory(messages) {
  return Array.isArray(messages) && messages.every(m=>m && ['user','assistant'].includes(m.role) &&
    validText(m.content) && Object.keys(m).every(k=>k==='role'||k==='content'));
}

export function conversationInput(prompt,history=[]) {
  return history.length ? {messages:[...history,{role:'user',content:prompt}]} : prompt;
}

// This is also the runner's on-disk inputBindingSha256 contract. Only the
// verified file fields are sent on the wire, regardless of attachment kind.
export function trialBinding({prompt,initialHistory=[],revision='',attachments=[],revisions}) {
  return {prompt,revision,attachments:attachments.map(({path,content,sha256})=>({path,content,sha256})),
    ...(initialHistory.length?{initialHistory}:{}),...(revisions?.length?{revisions}:{})};
}
