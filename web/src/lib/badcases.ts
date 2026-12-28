import type {Translate} from './i18n';
import {label} from './diagnosis';

export interface Row {
  traceId:string;caseId:string;topic:string;trial:number;agentVersion:string;agentId:string;position:number;repeat:number|null;urgent:boolean;
  groupKey:string;frequency:number;state:string;tier:string;cause:string;level:string;flags:string[];
  priority:number;inputPreview:string;queueId:string|null;regressionId:string|null;
}
export interface List {items:Row[];counts:Record<string,number>;total:number;offset:number;limit:number}
interface Cause {
  code:string;label?:string;spanId?:string;level:string;expected?:{kind:string;value:string};gaps?:string[];
  chain?:{stage:string;spanId:string;seen:boolean|null}[];
  votes?:{spanId:string;score:number;quote?:string;reason?:string}[];
}
export interface Case extends Row {
  diagnosis:import('../components/CauseEvidence').Explanation;
  messages:{role:string;content:string}[];output:string;reviewable:boolean;parents:string[];
  active:Record<string,string[]>|null;
  evidence?:{note:string;correction:string;failureId:string;datasetId:string};
  report:{panel?:{status:string;rows:{name:string;scores:number[];minimum:number;status:string;blocking:boolean}[];evidence:{quote:string}[]};coverageGap?:boolean;independent?:{id:string;label:string;source:string;phrase?:string;passed:boolean;quotes?:string[]}[];business:string;impact:string;gate:[string,string][];causes:Cause[];sample?:{rate:number};
    retrieval?:{selected:number|null;provided:number|null;cited:number|null;missing:string[]|null;spanId:string};
    proposal?:{spanId:string;operator:string;from:number;to:number;before:{text:string};after:{text:string};preview?:{text:string;total:number;before:number;after:number;regressions:string[]}}};
  attempts:{candidateId:string;revision:string;trial:number|null;cohort:string;latest:boolean;version:string;status:string;reason:string;reply:string}[];
}
export const states=['pending','second_review','disputed','investigate','waiting','inconclusive','reopened','verified','dismissed'];
const names:Record<string,[string,string]>={
  panel_failure:['历史双评提示失败','Archived reviewers flagged'],panel_dispute:['历史双评分歧','Archived reviewers disagree'],
  clear:['未检出异常','No anomaly'],pending:['待初审','Awaiting review'],second_review:['待独立复核','Second review'],disputed:['复核分歧','Disputed'],
  investigate:['待排查','Investigate'],waiting:['待新版复测','Awaiting retest'],inconclusive:['复测证据不足','Inconclusive'],
  reopened:['复测失败','Reopened'],verified:['复测通过','Verified'],dismissed:['人工判定合格','Cleared by review'],
  open:['待处理','Open'],closed:['已关闭','Closed'],investigating:['排查中','Investigating'],
  claim:['认领','Claimed'],release:['取消认领','Released'],note:['调查记录','Note'],split:['拆分','Split'],merge:['合并','Merged'],
  merged_into:['已并入其他问题','Merged into another issue'],split_from:['从同类问题拆出','Separated'],
  coverage:['缺评','Unassessed'],missing_assessment:['缺少业务评测','Missing assessment'],independent_failure:['独立检查失败','Independent check failed'],
  anomaly:['异常','Anomaly'],sample:['成功抽检','Positive sample'],engineering:['工程异常','Engineering'],
  safety:['安全或授权','Safety or consent'],failure:['业务未通过','Business failure'],escaped:['两层门禁漏检','Missed by both gates'],
  execution:['执行失败','Execution failed'],incomplete:['链路不完整','Incomplete trace'],negative:['负反馈','Negative feedback'],
  unresolved_check:['有未决判定','Undecided checks'],revised:['多次修改','Repeated revisions'],edited:['大幅改写','Large edit'],
  cancelled:['用户取消','Cancelled'],bloat:['上下文过长','Large context'],recurrence:['回归复发','Recurrence'],
  judge_disagreement:['同一指标评分不一致','Judges disagree'],unverified_quote:['裁判引用无法核实','Unverified judge quote'],
  citation_gap:['引文未出现在上下文','Citation absent from context'],generation_gap:['生成时可能遗漏','Possible generation omission'],
  profile_gap:['画像可能遗漏用户信息','Possible profile omission'],
  profile:['画像','Profile'],context:['上下文','Context'],generate:['生成','Generation'],record:['记录','Record'],
  assemble:['组装','Assembly'],delivery:['送达','Delivery'],mustInclude:['必须保留','Must include'],
  expectedReplies:['参考回答','Reference answer'],mustExclude:['不得包含','Must exclude'],atMostOnce:['至多出现一次','At most once'],
  evidence:['缺少可信回执或样本不可比','Unverified receipt or ineligible sample'],assertion:['回归规则失败','Rule failed'],
  quality:['另有质量异常','Other quality failure'],human:['人工判定失败','Failed review'],
  gates:['缺少完整门禁或业务结论','Missing gate or business evidence'],matched:['规则和质量检查通过','Rule and quality checks passed'],
  missing_receipt:['缺少独立调用回执','Missing execution receipt'],duplicate_receipt:['调用回执重复','Repeated execution receipt'],
  judge_evidence:['裁判评分或引文无法验证','Unverified judge evidence'],stability:['稳定性门禁未通过','Stability gate not passed'],
  incomplete_session:['会话未收齐','Session still incomplete'],context_changed:['前文、输入或附件变化','Changed history, input or attachment'],
  business_review:['规则通过，需复核回答含义','Rule passed, meaning needs review'],rubric_changed:['评测标准变化','Assessment criteria changed'],
  ambiguous_version:['版本顺序不明确','Ambiguous revision order'],
  plan_mismatch:['复测轮次计划不一致','Different trial plans'],expired:['原记录已过期','Trace expired']
};
export const name=(key:string,t:Translate)=>Object.hasOwn(names,key)?t(...names[key]):label(key,t);
export const gateLabel=(status:string|undefined,t:Translate)=>status==='passed'?t('通过','Passed'):
  status==='failed'?t('未通过','Failed'):t('证据不足','Insufficient');
export function advice(code:string,t:Translate) {
  switch(code){
    case 'record_truncated':return t('优先保留关键事实，再比较扩大记录上限后的结果。','Keep essential facts first and compare a higher record limit.');
    case 'judge_disagreement':case 'unverified_quote':return t('对照实际回复核对引文，独立标注争议指标。','Check quotes against the delivered reply and review the disputed criterion independently.');
    case 'context_priority':return t('固定用户输入和资料，只调整指令顺序做对照。','Hold input and evidence fixed while testing instruction order.');
    case 'citation_gap':return t('对照入选和实际传入的资料 ID，核对生成引用。','Compare selected IDs, supplied context and citations.');
    case 'profile_gap':return t('检查画像抽取和跨轮合并是否保留用户原话。','Check extraction and cross-turn profile updates.');
    case 'generation_gap':case 'generation_violation':return t('固定上下文重跑生成节点，核对输出和发送前检查。','Repeat generation with the same context and check the pre-send decision.');
    case 'assembly_omission':case 'assembly_violation':case 'delivery_mismatch':return t('对比生成、组装、渠道回执三处文本。','Compare generated, assembled and delivered text.');
    case 'execution_error':case 'policy_blocked':return t('核对出错或拦截节点，确认请求是否送达。','Inspect the failure or block and verify delivery.');
    default:return t('现有证据无法定位唯一原因，先核对原话、回执和判定依据。','Check the conversation, receipt and judgments before assigning a cause.');
  }
}
