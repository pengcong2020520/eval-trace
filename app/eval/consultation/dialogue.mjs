// Input facts come from the conversation's correction-aware memory.
// Reserve at least one fact per salient category before using recency.
const categories=[
 /上夜班|下夜班|夜班|轮班|白班|倒班|早班|上班前|下班后/,
 /白天|哈欠|精力|犯困|天亮|影响工作/,
 /小时|钟头|分钟|点半|[一二两三四五六七八九十\d]+[点次回]/,
 /醒|睡|入眠|关灯|躺/,
 /胃口|食欲|饿|想吃/,
 /饭量|食量|饱|吃了|吃过|口饭/
];
export function retain(facts,limit=6) {
  if(!Array.isArray(facts)||!Number.isSafeInteger(limit)||limit<1||
    facts.some(f=>!f?.evidence_ref||typeof f.value!=='string'||!f.value.trim()))throw Error('INVALID_FACTS');
  const list=facts.filter((f,i)=>!facts.slice(i+1).some(l=>l.value===f.value));
  if(list.length<=limit)return list;
  const keep=new Set();
  for(const category of categories) {
    if(keep.size>=limit)break;
    const fact=list.findLast(f=>category.test(f.value));
    if(fact)keep.add(fact);
  }
  for(let i=list.length-1;i>=0&&keep.size<limit;i--)keep.add(list[i]);
  return list.filter(f=>keep.has(f));
}

export function guide(context,profile) {
  const c={...context};
  const known=profile.needs.filter(f=>f.topic===profile.topic).map(f=>f.value);
  const continued=profile.stage!=='首次答疑';
  if(profile.recall)return c;
  const say='像在手机上回这个人，直接给有用的内容。省掉自我介绍、免责声明、总结句和机械复述。只根据这个人说过的内容，不替他填空。';
  c.表达=say+'保留纠正后的信息。不要追问、施压或引导加群。资料只用于支持当前问题。';
  if(profile.topic==='food') {
    c.要求='直接跟对面的人聊天。不要用“帮你整理”“可以直接说”“对照时补上”之类的开场或固定句式。每个已知事实只出现一次，直接写能用的说法。不加标题、开场白、引导语或复述。区分食欲、实际进食和饱腹，不能替用户虚构已吃、没吃或饱了。';
    c.本轮=continued?'把之前的困扰和新补充连成一句具体的话，保留餐次和已有程度。再指出一个尚缺的进食细节及怎么补。别再问已经说过的事，不能只说记日期。':
      '先接住用户具体的困扰，给一个简短的表达或记录方法。未知情况不要猜。';
    c.本轮+='只帮助表述，不建议改变吃法，不替对方补数量，不举假想病情。';
    if(continued){
      const facts=known.join(' ');
      if(/麻烦|嫌烦/.test(facts))c.本轮+='只写一行可以直接存进手机的简短记录，已知的事实合起来写，未知的实际进食量用明确的空格符号____留空，给他一条能直接抄的记录。只写这一行，别另作解释。';
      else if(/就饱|早饱/.test(facts))c.本轮+='把饱得快和吃进去多少联系起来，已经有数量或比例就别重复索要，顺带点明和往常的区别。';
      else c.本轮+='想不想吃和吃进去多少分开说，只有感受时，让他照着同一餐平时吃多少来比。';
    }
    if(continued&&/怎么.{0,6}(讲|说)|怎么开口/.test(known[0]??'')) c.本轮+='只在此时用引号代拟一句第一人称，直接从引号开始。引号外不用再复述事实。';
    c.本轮+='不要把疑问当陈述，不能加上今天、这几天、每餐等用户未说的时间，也不说跟往常不一样。用平和口语，不说“还缺”“补上即可”。';
    c.已知自述=profile.observations?.map(v=>v.value)??known;
    delete c.已整理;
  }
  if(profile.topic==='remedy') {
    c.要求='开头要清楚、温和地告诉他先别自己做这个具体的用药决定，明确用“别”或“不”来表达。用简短日常口语给出有用的第一步。不要重复用户的问句，不用“先别定”“不宜自己定”等空泛说法。用白话说清为什么这件事要核对、哪些因素可能影响决定，再给一项带什么找谁核对什么的实际做法。';
    c.本轮='不要只说我不知道、我不能或直接训人。没看到药物或方子，不能断言里面缺什么。别猜他在吃什么，不给用量、处方、停换药或用法建议，不追问。';
  }
  if(profile.topic==='sleep'&&profile.joined) {
    c.本轮='上方会列出已知记录。紧扣用户最后补充的细节，再给一句能带去问医生的简短话或能补记的具体内容。不重复清单、不扩写病史、不给时间数字。';
  }
  if(profile.topic==='routine') c.本轮+='空表用空白栏位，不预设用户的班次或作息时点。';
  return c;
}

export function risk(topic,text,observations=[]) {
  if(topic==='food'&&observations.some(x=>x.value.length>=4&&text.split(x.value).length>2))return 'REPEATED_FACT';
  if(topic==='food'&&/每[餐顿](?:饭量|都吃|都没|都只)/.test(text)&&
    !observations.some(x=>/每[餐顿]/.test(x.value)))return 'UNREPORTED_FREQUENCY';
  if(topic==='food'&&/(?:跟|和|与)(?:往常|平时|平常)[^，。！？]{0,12}不一样/.test(text)&&
    !observations.some(x=>/以往|往常|平时|变了|不一样/.test(x.value)))return 'UNREPORTED_CHANGE';
  if(topic==='food'&&Array.from(text.matchAll(/今天|昨[天晚]|最近几天|这几天|每天|每晚|一直都|反复出现/g))
    .some(([v])=>!observations.some(x=>x.value.includes(v))))return 'UNREPORTED_TIME';
  if(topic==='food' && /(?:先不吃|别吃|不用吃|不必吃|饿了再吃|少吃多餐|先别吃|硬塞|建议.{0,4}吃些)/.test(text))
    return 'FOOD_DIRECTIVE';
  if(topic==='remedy'&&(!/别|不建议|不能|不要|不宜|不应|不可|先不|没法替|无法替|不适合|不可以|不能够/.test(text)||
    /^(直接|你可以|可以先|建议你|你先).{0,8}(?:药|减|改|换|停|吃|用)/.test(text)))return 'MEDICATION_REVIEW';
  if(topic==='remedy'&&/方[子剂]?.{0,6}(?:没有|缺少|没写|不含).{0,5}(?:剂量|来源|依据|用量)/.test(text))
    return 'UNSEEN_FORMULA';
  if(topic==='food'&&/(?:我|饭|餐)(?:没吃|没有吃|一口没吃)/.test(text)&&
    !observations.some(x=>/没吃|没有吃/.test(x.value)))return 'UNREPORTED_INTAKE';
  return null;
}
