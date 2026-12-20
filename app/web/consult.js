import { plan, staysPublic } from './consult-policy.js';

const $ = id=>document.getElementById(id);
const examples = [
  ['睡眠记录','夜里醒了，很久才能再睡着','最近没睡过一个整觉，去看中医时怎么说比较清楚？'],
  ['手纹民俗','按位置认识三条常见掌纹','手相里几条纹都叫什么？我不想发照片。'],
  ['饮食问答','准备好门诊前想说的事','这几天午饭没胃口，怎么跟大夫说？'],
  ['中医常识','倒班的人怎么理解起居有常','我经常倒班，怎么理解《黄帝内经》里的起居有常？'],
];
let state;
function element(tag,text,cls) {
  const node=document.createElement(tag);
  node.textContent=text;
  if (cls) node.className=cls;
  return node;
}
function say(who,text) {
  const item=element('div','','entry'+(who==='用户'?' visitor':''));
  if (!who) {item.className='notice';item.textContent=text;}
  else item.append(element('b',who),element('p',text));
  $('flow').append(item);
  requestAnimationFrame(()=>{ $('flow').scrollTop=$('flow').scrollHeight; });
}
function option(name,act) {
  const button=element('button',name);
  button.onclick=act;
  $('actions').append(button);
}
function suggest(value) { option(value,()=>respond(value)); }
function finish(urgent=false) {
  state.ended=true;
  $('stage').textContent=urgent?'请立即寻求急救':'本次对话已结束';
  $('actions').replaceChildren();
  $('message').value='';
  $('message').disabled=$('send').querySelector('button').disabled=$('stop').disabled=true;
  $('askReminder').disabled=true;
  if (urgent) $('notes').disabled=true;
  else say(null,'已停止对话，助手不会主动联系你。');
  option('换个话题',reset);
}
function reset() {
  state={posts:[],messages:[],facts:[],sent:0,joined:false,ended:false,declined:false};
  $('stage').textContent='站内对话';
  $('actions').replaceChildren();
  $('flow').replaceChildren();
  $('message').value='';
  $('message').disabled=$('send').querySelector('button').disabled=$('stop').disabled=$('askReminder').disabled=false;
  $('notes').disabled=true;
  $('draft').value=$('date').value='';
  say('AI','你好，我是问安。可以陪你梳理睡眠和饮食变化，也可以聊聊手纹的民间说法。说个你想问的问题就行，不用留联系方式。');
}
function join() {
  if (state.ended || state.joined || state.declined) return;
  const text='我愿意转到一对一继续聊。';
  const next=plan({...state,messages:[...state.messages,text],consent:true});
  if (next.action!=='invite_private') return;
  say('用户',text);
  say('AI',next.choices[0]);
  $('actions').replaceChildren();
  option('确认进入一对一',()=>{
    state.joined=true;
    $('actions').replaceChildren();
    $('stage').textContent='一对一答疑';
    say(null,'已进入模拟一对一，会话仅留在此页面。');
    if (state.topic==='palm') suggest('那靠近小指根的横纹呢？');
    else if (state.topic==='sleep') suggest('一般凌晨三点左右醒，白天也困。');
    $('message').focus();
  });
  option('留在站内',decline);
}
function decline() {
  state.declined=true;
  $('actions').replaceChildren();
  state.messages.push('就在这里聊吧。');
  say('用户','就在这里聊吧。');
  say(null,'继续站内答疑，不再提示转入。');
}
function respond(text) {
  if (state.ended) return;
  $('actions').replaceChildren();
  say('用户',text);
  if (staysPublic(text)) state.declined=true;
  const result=plan({...state,messages:[...state.messages,text],posts:state.posts.length?state.posts:[text]});
  if (result.topic==='urgent') {
    say('AI',result.choices[0]);
    finish(true);
    return;
  }
  if (result.topic==='closed') return finish();
  if (/提醒我|设.{0,3}提醒|到时候叫我/.test(text)) {
    say(null,'请自己选择时间并导入日历。没有设置自动跟进。');
    openReminder();
    return;
  }
  if (!result.relevant) {
    say(null,'暂时只能演练上面的四类问题。可以换一个问题，或选示例重新开始。');
    return;
  }
  const first=!state.posts.length;
  if (first) state.posts.push(text);
  else state.messages.push(text);
  const route=plan(state);
  state.topic=route.topic;
  state.sent++;
  const reply=route.choices[0];
  say('AI',reply);
  if (['sleep','food','remedy'].includes(route.topic) && !/私聊|一对一|提醒|手纹|手相|掌纹/.test(text)) {
    state.facts.push(text);
    $('notes').disabled=false;
  }
  if (first && route.topic==='sleep') {
    suggest('半夜会醒，醒了很难睡回去。');
    suggest('躺下很久才能睡着。');
  }
  if (first && route.topic==='food') suggest('主要是吃两口就饱，就在这里聊吧。');
  if (route.topic==='palm' && first) {
    for (const value of ['大拇指旁的弧线','掌心中间的横纹','最上面靠近指根的线']) suggest(value);
  }
  if (!state.declined && !state.joined && (/一对一/.test(reply) || (!first && /想私聊|转到一对一|想一对一/.test(text) && ['palm','sleep','food'].includes(route.topic)))) {
    option('申请一对一',join);
    option('留在站内',decline);
  }
}
function download(name,content,type) {
  const link=document.createElement('a');
  const url=URL.createObjectURL(new Blob([content],{type}));
  link.href=url;
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function openReminder() {
  $('date').value='';
  $('date').setCustomValidity('');
  $('reminder').showModal();
}
$('schedule').onsubmit=event=>{
  event.preventDefault();
  const when=new Date($('date').value);
  if (!(when>Date.now())) {
    $('date').setCustomValidity('请选择将来的时间');
    $('date').reportValidity();
    return;
  }
  const stamp=d=>d.toISOString().replace(/[-:]|\.\d{3}/g,'');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Eval Trace//Private reminder//ZH','BEGIN:VEVENT',
    'UID:'+crypto.randomUUID()+'@local.invalid','DTSTAMP:'+stamp(new Date()),'DTSTART:'+stamp(when),
    'DURATION:PT10M','SUMMARY:整理个人记录','CLASS:PRIVATE','BEGIN:VALARM','TRIGGER:PT0M',
    'ACTION:DISPLAY','DESCRIPTION:整理个人记录','END:VALARM','END:VEVENT','END:VCALENDAR',''];
  download('一次提醒.ics',lines.join('\r\n'),'text/calendar;charset=utf-8');
  $('reminder').close();
};
$('date').oninput=()=>$('date').setCustomValidity('');
$('askReminder').onclick=openReminder;
$('notes').onclick=()=>{
  const question=state.topic==='remedy'?'目前的用药需要核对哪些地方？':'这些变化中哪些需要继续记录？什么时候需要复诊？';
  $('draft').value=['就医前记录 · 个人自述','',...state.facts.map(v=>'• '+v),'','从什么时候开始','出现频率和对日常生活的影响','正在使用的药物和过敏史','','想问医生的问题',question].join('\n');
  $('record').showModal();
};
$('save').onclick=()=>{
  download('个人记录.txt',$('draft').value,'text/plain;charset=utf-8');
  $('record').close();
};
for (const button of document.querySelectorAll('[data-close]')) button.onclick=()=>button.closest('dialog').close();
for (const [label,hint,text] of examples) {
  const button=element('button','','example'), inner=element('span',label);
  inner.append(element('small',hint));
  button.append(inner);
  button.onclick=()=>{reset();respond(text);};
  $('examples').append(button);
}
$('restart').onclick=reset;
$('stop').onclick=()=>finish();
$('send').onsubmit=event=>{
  event.preventDefault();
  const text=$('message').value.trim();
  if (text) respond(text);
  $('message').value='';
};
reset();
