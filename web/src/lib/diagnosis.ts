import type { Translate } from './i18n';

export type Verdict = 'passed' | 'failed' | 'unknown';
type Trigger = 'user' | 'system' | 'callback';
type Impact = 'sent' | 'stopped' | 'withheld' | 'unconfirmed';
type Level = 'reproduced' | 'observed' | 'hypothesis' | 'insufficient';
export interface Finding {
  code:string; level:Level; kind:'signal'|'control'|'business'; spanId:string|null;
}
export interface ReplayPlan {
  spanId:string; operator:'tail'|'select'|'containsAny'; reason?:string;
  etag?:string; field?:string; original?:number|string; suggested?:number|string;
}
export interface ReplayResult {
  verifiedBaseline:boolean; externalCalls:number; changed:boolean; added:string[]; removed:string[];
  before:{text?:string;ids?:string[];passed?:boolean}; after:ReplayResult['before'];
}
interface Sample {status:'passed'|'failed'|'blocked'; reason?:string; text?:string; failed?:string[]}
export interface Contrast {
  spanId:string; writerId?:string; field?:string; original?:string; replacement?:string;
  reason?:string; criteria?:string[]; before?:Sample; after?:Sample;
  outcome:'improved'|'regressed'|'both'|'neither'|'unverified';
}
export interface Analysis {
  ratings?:{spanId:string;quoted:boolean;scored:boolean}[];
  contrasts?:Contrast[];
  impact:Impact; business:Verdict; incomplete:boolean; execution:'error'|'ok';
  checks:{id:string;label:string;dimension:string;passed:boolean|null;rule?:{kind:string;value:string};spanId:string}[];
  findings:(Finding & {refs:string[];gaps:string[];checkId?:string;replayId?:string})[];
  plans:ReplayPlan[];
}
interface Reference {
  traceId:string; position:number; trigger:Trigger; startMs:number;
  businessTaskId:string; sessionId:string; name:string;
}
export interface Related {session:Reference[];task:Reference[];limit?:number;partial:boolean}
export interface Turn {
  startMs:number|null;
  traceId:string; position:number; trigger:Trigger; taskId:string; input:string; output:string;
  elapsedMs:number|null; impact:Impact; l1:Verdict; l2:Verdict; l3?:Verdict; trialResult?:Verdict; execution:string;
  business:Verdict; checks:number; findings:Finding[]; incomplete:boolean;
  matched?:{spanId:string;otherTraceId:string;trial:number;count:number};
  contrasts?:{spanId:string;outcome:string;before?:string;after?:string}[];
}
export interface Session {
  planId?:string; caseId:string; series:string; trial:number; repeat:number; panelComplete:boolean; cohort:string; topic:string; channel?:string;
  origin?:'reconstructed'|'observed'; eligible:boolean; total:number;
  sessionId:string; agentVersion:string|null; focus:string; requests:Turn[]; complete:boolean;
  l1:Verdict; l2:Verdict; joint:Verdict; business:Verdict; execution:string;
}
export interface Investigations {
  datasets:{id:string;series:string;source:string;requests:number}[];
  selected?:string;partial:boolean;sessions:Session[];
}

const labels:Record<string,[string,string]> = {
  record_truncated:['记录上限截掉了已知事实','Record limit dropped a known fact'],
  generation_violation:['生成的答复已含违规用词','Flagged wording in the generated text'],
  assembly_violation:['组装时加入了违规用词','Flagged wording added in assembly'],
  assembly_omission:['生成时有这条事实，组装后丢失','Assembly dropped a generated fact'],
  delivery_mismatch:['渠道回执与组装结果不一致','Delivered text differs from assembled text'],
  context_priority:['提示重点可能偏离了用户需求','Guidance may have steered the answer off topic'],
  fact_missing:['遗漏了事实，尚不能确定在哪一步丢失','Fact missing at an unknown step'],
  policy_blocked:['发送前检查拦截了回复','Pre-send check blocked the reply'],
  blocked_but_sent:['检查已拦截，渠道仍有发送回执','Channel acknowledged a blocked reply'],
  missing_receipt:['缺少发送回执','Delivery unconfirmed'],
  execution_error:['执行出错，需核对错误回执','Execution error at the recorded step'],
  unresolved:['未通过业务检查，缺少定位依据','Failed check with insufficient evidence'],
  literal_gate:['只改关键词就改变了规则结果','Keyword alone changed the rule verdict'],
  selection_order:['先去重能改变入选资料','Selection changes with deduplication order'],
  already_covered:['候选内容已由已有资料覆盖','Candidates duplicate existing evidence'],
  reproduced:['局部已复现','Locally reproduced'], observed:['直接观测','Observed'],
  hypothesis:['待验证假设','Hypothesis'], insufficient:['证据不足','Insufficient'],
  business:['业务问题','Answer issue'],signal:['检索信号','Retrieval signal'],control:['判定偏差','Check sensitivity'],
  sent:['已送达','Delivered'],stopped:['已停止','Stopped'],withheld:['未发送','Withheld'],unconfirmed:['送达未知','Unconfirmed'],
  user:['用户','User'],system:['系统','System'],callback:['回调','Callback'],policy:['发送前检查','Pre-send check'],
  baseline:['优化前','Before'],candidate:['优化后','After'],blocked:['已拦截','Blocked'],
  improved:['仅变更组通过','Only variant passed'],regressed:['仅原条件通过','Only control passed'],
  neither:['两组均未通过','Neither passed'],both:['两组均通过','Both passed'],
  unverified:['无法核验','Unverified'],missing_source:['缺少原始生成证据','Missing original generation'],
  invalid_change:['未能确认单项差异','Single change unconfirmed'],
  unmatched_pair:['执行或评分证据不匹配','Call or evaluation mismatch'],
  passed:['通过','Pass'],failed:['未通过','Fail'],unknown:['待核验','Unknown'],
  tail:['保留记录条数','Record limit'],select:['去重顺序','Deduplication order'],containsAny:['在开头加入规则词','Prefix with a rule term'],
  first:['先去重再截取','Deduplicate before cutoff'],last:['先截取再去重','Cut off before deduplicating'],
  missing_evidence:['节点证据缺失或已脱敏','Evidence missing or redacted'],
  baseline_mismatch:['无法复现原结果','Baseline mismatch'],nothing_dropped:['已保留全部记录','All records retained'],
  already_matched:['原规则已命中','Already matched'], duplicate_card:['已有相同资料','Duplicate card'],
  capacity:['超出名额','Below cutoff'],filtered:['已过滤','Filtered'],selected:['已选用','Selected'],
  overlap:['内容重叠','Overlapping'],same_page:['同页去重','Same page'],
};
export function label(value:string, t:Translate) {
  return Object.hasOwn(labels,value)?t(...labels[value]):value;
}
export function findings(s:Session) {
  return s.requests.flatMap(r=>r.findings);
}
export function repeated(sessions:Session[],field:'joint'|'business') {
  const groups = new Map<string,Session[]>();
  for (const s of sessions) {
    if (!groups.has(s.caseId)) groups.set(s.caseId,[]);
    groups.get(s.caseId)!.push(s);
  }
  const full = [...groups.values()].filter(g=>g.length===g[0].repeat&&g.every(s=>s.panelComplete));
  return {total:full.length,passed:full.filter(g=>g.every(s=>s[field]==='passed'&&
    (field!=='joint'||!s.planId||s.requests.every(r=>r.l3==='passed')))).length};
}
export function rate(rows:Session[], field:'business'|'l1'|'l2'|'joint'='business') {
  const passed=rows.filter(s=>s[field]==='passed').length;
  return {passed,total:rows.length,unknown:rows.filter(s=>s[field]==='unknown').length,
    percent:rows.length?(100*passed/rows.length).toFixed(1)+'%':'—'};
}
