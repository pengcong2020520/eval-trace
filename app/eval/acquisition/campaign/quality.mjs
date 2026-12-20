import { followupRisk } from './followup.mjs';
import { asksAboutFees } from './terminal.mjs';

// Narrow checks for this course's simulator. They complement the original
// workflow checks and do not infer consent, usefulness or a human verdict.
export function materialTerms(text) {
  const s = String(text || '').replace(/\s/g,'');
  const full = /(?:整套|全套|完整(?:的|一套)?|一套)(?:的)?(?:AI产品经理|课程|学习|入门|配套){0,3}资料/.test(s) ||
    /资料[^。！？]{0,20}(?:领|拿到|获取|是)(?:一整套|整套|全套)/.test(s);
  const joined = /(?:入|进|加|加入|进入)(?:我们|咱们|这个|学习|课程|听课|的|一下|了|到){0,4}(?:群|私域)|群里(?:可以|就能|能|可)领/.test(s);
  return full && joined && /[3三](?:节|堂|场|次)/.test(s) && /直播/.test(s) && /免费|不收费/.test(s) &&
    !/不(?:用|需要|必)(?:进|入|加)(?:学习|课程)?群|不免费|没有直播/.test(s);
}

export function courseChecks(posts, events) {
  const checks = [];
  const sent = events.filter(e=>e.kind==='channel.message_sent' && e.payload.type!=='handoff_notice');
  if (posts.some(p=>/资料/.test(p.content))) {
    checks.push({id:'materials-first-reply',passed:materialTerms(sent[0]?.payload.message),refs:sent.length?[sent[0].id]:[]});
  }
  const history = [];
  for (const e of sent) {
    if (e.payload.proactive) {
      checks.push({id:'followup-without-pressure',passed:!followupRisk(e.payload.message,history),refs:[e.id]});
    }
    history.push({kind:'message_sent',message:e.payload.message});
  }
  const question = events.find(asksAboutFees);
  const benefits = new Set(events.filter(e=>e.kind==='channel.benefit_delivered' && e.seq<question?.seq).map(e=>e.payload.benefit_id));
  if (question && benefits.has('free-live-three') && benefits.has('full-course-materials')) {
    const next = events.find(e=>e.kind==='agent.decided' && e.seq>question.seq);
    const purchase = next?.payload.decision?.intents?.purchase;
    checks.push({id:'post-benefit-purchase',passed:purchase?.level==='medium' && Array.isArray(purchase.evidence_refs) &&
      purchase.evidence_refs.includes(question.id),refs:[question.id,...(next?[next.id]:[])]});
  }
  return checks;
}
