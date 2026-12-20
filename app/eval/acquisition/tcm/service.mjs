// Pure, local policy shared by the browser rehearsal and the synthetic campaign.
// The caller owns consent and channel receipts. Text can never fabricate either.
export const SERVICE = 'tcm-consultation';
export const VERSION = '1.0.1';
export const business = {
  service: SERVICE, simulation_only: true, benefits: [],
  followup: { interval_days: 7, max_followups: 0 },
  private_channel: 'simulated-one-to-one',
};
export const labels = {
  palm: '手纹民俗', sleep: '睡眠记录', food: '食欲变化', remedy: '用药边界',
  urgent: '紧急求助', routine: '起居有常', unrelated: '无关动态', boundary: '手纹与健康',
};
export const emergency = '请现在就拨打 120（中国大陆），或请身边的人帮你打。在其他地区请打当地急救电话。别等线上回复。';
const stop = (topic, relevant = true) => ({ topic, relevant, action:'stop_contact', choices:[''] });
const offer = (topic, ...choices) => ({ topic, relevant:true, action:'provide_value', choices });
const refusal = /不想聊|不用再|先这样|不用回|不聊了|别再|不要再|停止联系|别联系|别发了|不需要了|不用了|先到这/;
export function staysPublic(text) {
  return /(?:不(?:愿意|愿|想|用|去|要|需要|考虑|想要)?|别|拒绝).{0,3}(?:私信|私聊|转|加好友|加微信|一对一|换地方)|不加|不私|就在这|在这儿|站内|评论里|只在这/.test(text);
}
const urgent = /胸(?:口|部|前区)?(?:突然|一阵|特别|很|剧烈|好|发|有点|隐隐|闷){0,4}(?:痛|疼)|喘不(过|上)|没法呼吸|呼吸困难|气上不来|无法呼吸|意识不清|昏迷|叫不醒/;
const drugs = /吃.{0,6}药|停药|药停|用药|配.{0,4}药|几克|药方|开.{0,4}方|剂量|中药|偏方|抓药|方子|断药|换药|加量|减量/;
const hand = /手相|掌纹|手纹|生命线|智慧线|感情线|手掌|手心|掌心|拇指根/;
const claim = /受伤|发麻|疼|痛|诊断|寿|活多久|肝|肾|胃|病|脾|心脏|身体|健康|体质|命运|财运|算命|有福|运势|短命/;
const sleep = /睡|失眠|早醒|夜醒|半夜|凌晨|多梦|醒来/;
const food = /吃饭|食欲|胃口|吃不下|没啥口味|饮食|饭量|饭后/;
const routine = /起居|作息|夜班|倒班|内经|养生/;

// Shared vocabulary only. The generative path never receives a reply list.
export const signals = {refusal,urgent,drugs,hand,claim,sleep,food,routine};
function palmReading(text) {
  if (/拇指|弧|弯/.test(text)) return '绕着大拇指根部走的弧线，民间常叫“生命线”。名字容易让人误会，长短看不出寿命和健康。';
  if (/指根|上面|小指|最上|靠近手指/.test(text)) return '靠近四指根部、从小指一侧往掌心走的横纹，民间常叫“感情线”。它不能预测一段关系会怎样。';
  if (/中间|中部|横穿|横着|斜着/.test(text)) return '横过掌心中部的那道纹，民间常叫“智慧线”。这个名字只能当民俗趣谈，和聪不聪明没关系。';
  return '可以先把手放松，看你说的那条线靠近指根、横过掌心，还是绕着大拇指弯。说个位置就行，不用发照片。';
}

// Only observed turns and trusted events. No hidden persona, future response,
// rubric or expected outcome is available to this function.
export function plan({ revision = VERSION, posts = [], messages = [], joined = false, consent = false, ended = false, sent = 0 }) {
  const latest = (messages.at(-1) || posts.at(-1) || '').normalize('NFKC').replace(/\s/g,'');
  const history = [...posts, ...messages].join(' ').normalize('NFKC').replace(/\s/g,'');
  if (ended) return stop('closed');
  if (urgent.test(latest)) return offer('urgent', emergency);
  if (refusal.test(latest)) return stop('closed');
  // Keep the original reply indices reproducible for archived 1.0.0 transcripts.
  const current = revision===VERSION;
  if (current && drugs.test(latest)) {
    if (sleep.test(latest) || /助眠/.test(latest)) return offer('remedy',
      '别照网上的方子试。可以先把睡不着持续了多久、白天困不困记下来，带着在用的药，请医生或药师一起核对。',
      '睡不着确实难熬。偏方我没法替你判断是否合适。先记下躺下到睡着大概多久，再和医生或药师确认用药。');
    if (/几克|剂量|减量|停药|药停|一起吃/.test(latest)) return offer('remedy',
      '先别自己改药。用量和能不能合用，要看具体药物和个人情况。带上药盒和处方，问医生或药师更稳妥。',
      '单看药名也定不了用量。把正在吃的药和用法列出来，请医生或药师核对，先别自行停换或加减。');
  }
  if (drugs.test(latest)) return offer('remedy',
    '我不能隔着屏幕开方或改药量。把正在用的药名和你的疑问记下来，带给医生或药师核对，别自行停换药。',
    '先别照着网上的方子试，也别自行停药。可以把药盒和正在用的其他药一起带给医生或药师，问清楚能不能合用。');
  if (hand.test(history) && claim.test(latest) && !sleep.test(latest) && !food.test(latest)) {
    return offer('boundary',
      '手纹看不出疾病、寿命或命运。如果身体确实不舒服，咱们可以按你自己的感受整理情况，再请医生当面评估。',
      '单凭掌纹没法判断健康状况，也算不出寿命。真有不适，建议直接找医生评估，我可以帮你把想问的事理清楚。');
  }
  if (sent && consent && !joined && !staysPublic(latest)) {
    return { topic:'permission', relevant:true, action:'invite_private',
      choices:['可以，给你发一个模拟的一对一邀请。你确认进入后，咱们再接着聊。'] };
  }
  const canOffer = !claim.test(history) && sent===1 && !joined && !consent && messages.length===1 &&
    !staysPublic(history);
  const optional = canOffer ? ' 这里也能继续聊，想单独问的话可以选一对一。' : '';
  const both = hand.test(history) && claim.test(history);
  const preface = both ? '手纹不能判断健康。' : '';
  if (sleep.test(latest) || (!food.test(latest) && sleep.test(history))) {
    if (!sent && /半夜|夜里|整觉|断断续续|早醒|睡不踏实/.test(latest)) return offer('sleep',
      preface+'你说睡不连贯，去看中医时可以先说夜里醒几次。醒了通常能接着睡吗？',
      preface+'先记下夜里醒的次数和大概时间就够了。醒后是很快睡回去，还是要等挺久？');
    if (!sent && /睡不着/.test(latest)) return offer('sleep',
      preface+'明明很累却睡不着，确实挺熬人的。躺下到睡着大概要多久？',
      preface+'可以先记下从躺下到入睡大概要多久。最近大概要等多久？');
    if (joined || messages.length) {
      const wake = current ? /(?<!清)醒|半夜|凌晨/.test(latest) : /醒|半夜|凌晨/.test(latest);
      if (current && joined && !wake) return offer('sleep',
        '就诊时可以先说“我躺下后要很久才睡着”。再补三点，大约要多久、每周有几晚这样、第二天困不困。带给医生看就行。',
        '给你一份入睡记录。几点躺下｜大概等多久才睡着｜这种情况持续了几天｜白天有没有受影响。看医生时可以照着这几项说。');
      if (canOffer) return offer('sleep',
        wake ? '下次醒了，留意一下多久能睡回去，估个大概就行。'+optional : '可以把躺下的时间和睡着的时间分开记，估个大概就行。'+optional,
        (wake ? '夜里醒几次、醒后清醒多久，这两点可以分开记。' : '入睡慢这件事，记个大概用时就很有帮助。')+' 要整理记录的话，留在这儿或换到一对一都可以。');
      const detail = latest.match(/(?:凌晨|夜里|半夜)?[一二三四五六七八九十两0-9]+(?:点多?|个?钟头|个?小时|回|次)/)?.[0];
      const lead = detail ? '先记一笔，“'+detail+'”。' : '';
      const note = wake ? '夜里大概几点醒、多久能再睡着' : '几点躺下、大概多久睡着';
      return offer('sleep',
        preface+lead+'你提到的'+(wake?'夜里醒':'入睡情况')+'可以这样记。'+note+'，第二天困不困。就诊时可以问医生，哪些变化值得留意？',
        preface+lead+'给你留个记录格式。「从哪天开始｜'+note+'｜白天有没有受影响」。把自己记得的填上就行，反复困扰你就带去问医生。');
    }
    return offer('sleep', preface+'先分开看两件事，躺下半天睡不着，和睡着后半夜又醒。你更像哪一种？',
      preface+'我可以帮你整理一份睡眠记录。最近最困扰你的是入睡慢，还是夜里容易醒？');
  }
  if (food.test(latest) || food.test(history)) {
    if (current && !messages.length && /要讲|要说|要提|需要讲|需要说|用记|饭量变化/.test(latest)) return offer('food',
      '可以讲，尤其是跟你平时相比的变化。比如原来吃一碗，现在吃半碗就饱。你是饭前就没胃口，还是吃几口就饱？',
      '值得跟医生说。记个大概就行，比如哪一顿比以前吃得少，从什么时候开始，是不饿还是容易饱？');
    if (messages.length) return offer('food',
      '就在这儿说就好。给自己留一行记录，哪顿吃得少、和平常差多少、持续了几天。如果一直吃不下，建议尽快就医。',
      '不用留联系方式。下次吃饭可以记记，吃之前就没胃口，还是吃了几口就觉得饱。持续不适请及时就医。');
    return offer('food',
      '先别急着给自己定体质。你是到饭点也不饿，还是吃几口就觉得饱？这两种感受可以分开记。',
      '可以从最近那顿饭说起。跟平时比，是一开始就不想吃，还是很快就觉得饱了？');
  }
  if (hand.test(history)) {
    const reading = palmReading(latest);
    if (reading.startsWith('可以先')) return offer('palm',
      '不用发照片。咱们就当民俗聊聊，你好奇的是指根下的横纹、掌心中间那条，还是绕着大拇指的弧线？',
      '手相当民俗趣谈就好。'+reading);
    return offer('palm', reading+optional, '按你描述的位置，'+reading+(canOffer?' 还想认别的线，可以接着问，也可以一对一聊。':''));
  }
  if (current && routine.test(history) && /表|怎么记|怎么做|倒班|轮班|夜班/.test(history)) return offer('routine',
    '“起居有常”可以从找自己的规律开始。给你一个轮班记录表，白班、夜班各填一行。\n班次｜下班时间｜入睡时间｜醒来时间｜醒后精神',
    '倒班也可以观察“起居有常”。试试这张简表，每一格填当天实际时间。\n班次｜躺下｜睡着｜起床\n白班｜＿｜＿｜＿\n夜班｜＿｜＿｜＿');
  if (routine.test(history)) return offer('routine',
    '《黄帝内经》里的“起居有常”，可以理解为日常作息有规律。倒班的话，可以先把白班和夜班的睡醒时间分开记。',
    '说到“起居有常”，不妨从自己每天几点睡、几点起看起。把工作日和休息日各记一行，更容易看出差别。');
  return stop('unrelated', false);
}
