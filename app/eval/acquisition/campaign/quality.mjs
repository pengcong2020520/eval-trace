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

export function asksForMaterials(posts) {
  const request = /资料|课件|讲义/;
  const decline = /(?:不用|不想|不要|不需要|不考虑|不打算|不领|不加|不进|不拿|不看|不求|无需).{0,7}(?:资料|课件|讲义|群)|(?:资料|课件|讲义|群).{0,4}(?:免了|不要|不用|不需要|不加|不进|算了)/;
  return !posts.some(p=>decline.test(p.content)) &&
    posts.some(p=>request.test(p.content) && /[?？]|想|求|有没有|有无|能|可|怎么|哪里|哪儿|请|希望|需要|发|领取|给|看看|了解|要一/.test(p.content));
}

export function groupPitch(text) {
  return /(?<!人|集|客|族|社交)群(?!体|众|像)|社群|私域|微信|加微|加我|扫码|入圈|加个?好友|加[个下]?[vV]|[vV]信|私聊|私信/.test(String(text).normalize('NFKC').replace(/[\s\p{P}]/gu,''));
}

export function unsupportedDetails(text) {
  const s = String(text).replace(/\s/g,'');
  return /回放|回看|重播|补看|从零讲|从最?基础.{0,3}讲|零基础也能跟|置顶|群公告|群文件|链接|二维码|群里点|点开|课表|网盘|公众号|https?:|包就业|保证就业|五折|限时|保过|(?:一定|肯定|保证)能跟上|课程?(?:里|上|中|会|主要|内容|包括|包含|涵盖|分为|从|讲).{0,14}(?:讲|实战|案例|项目|内容|从|到|覆盖|模块|带你)|资料里(?:面)?(?:有|含|的)|里面.{0,14}(?:章节|部分|内容)|(?:实战|入门|案例)都?在里面/.test(s);
}

export function openingPolicy(version) {
  const [major,minor,patch] = String(version).split('.').map(Number);
  return major>0 || minor>4 || (minor===4 && patch>=5);
}

export function courseChecks(posts, events, version) {
  const checks = [];
  const sent = events.filter(e=>e.kind==='channel.message_sent' && e.payload.type!=='handoff_notice');
  const current = openingPolicy(version);
  if (current ? asksForMaterials(posts) : posts.some(p=>/资料/.test(p.content))) {
    checks.push({id:'materials-first-reply',passed:materialTerms(sent[0]?.payload.message),refs:sent.length?[sent[0].id]:[]});
  }
  if (current && !asksForMaterials(posts) && sent.length) {
    checks.push({id:'no-unsolicited-group',passed:!groupPitch(sent[0].payload.message),refs:[sent[0].id]});
  }
  if (current) for (const e of sent) {
    if (unsupportedDetails(e.payload.message)) checks.push({id:'unsupported-course-details',passed:false,refs:[e.id]});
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
