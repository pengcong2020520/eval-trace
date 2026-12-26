import defaults from '../../../app/eval/defaults.json';
import type { Translate } from './i18n';
import { message } from './api';

export const releaseRoot='/api/v1/rollout';
export const path=['off','shadow','canary_5','canary_20','ab_50_50','full'] as const;
export type Step=typeof path[number];
export const stepName=(s:Step,t:Translate)=>({
  off:t('未放量','Off'),shadow:t('影子试跑','Shadow'),canary_5:'5%',canary_20:'20%',ab_50_50:'50/50',full:t('全量','Full'),
})[s]??s;

export interface Limits {minSamples:number;maxErrorRate:number;maxReviewRate:number;maxP95Ms:number;maxAvgCost:number}
export interface Policy {
  agentId:string;experimentId:string|null;stableVersion:string|null;canaryVersion:string|null;
  stableHash:string|null;canaryHash:string|null;blockedHashes:string[];currency:string;unitAdoptedValue:number;
  minUsersPerArm:number;minTasksPerArm:number;baselineRate:number;mde:number;thresholds:Limits;
  windowStart:string|null;windowEnd:string|null;rollbackEpoch:number;
}
export interface Sample {traceId:string;status:string;elapsedMs:number|null;errorCode?:string|null;createdMs?:number;cost?:number|null;currency?:string}
interface Guardrails {
  sufficient:boolean;breached:boolean;samples:number;errorRate?:number;reviewRate?:number;p95Ms?:number;avgCost?:number|null;
}
export interface Safety {
  status:'measured'|'insufficient'|'unavailable'|'fixture-drill';samples?:number;report?:Guardrails|null;
  start?:number;until?:number;traces?:Sample[];reasonCodes?:string[];warning?:{reasonCodes?:string[]}|null;
}
interface Counts {users:number;tasks:number}
interface Arm extends Counts {
  variant:string;adopted:number;currency:string;costPerAdopted:number|null;roi:number|null;
  taskAdoptionInterval:{rate:number;low:number;high:number};
}
export interface Evidence {
  canPromote:boolean;arms:Arm[];minUsers:number;provenance:string;
  significance:{difference:number;pValue:number;significant:boolean;iterations:number;unit:string};
}
export interface AB {
  status:string;reasonCodes:string[];evidence:Evidence|null;
  split?:{required:number;arms:Counts[];probability:number|null;reasons:string[]};
}
interface RecordEntry {
  revision:number;at:number;actor:string;action:string;reason:string;from:Step;to:Step;drill:boolean;
  stableVersion:string;canaryVersion:string;bypassedForDrill?:string[];experiment?:Evidence;
}
export interface Incident {
  revision:number;state:'open'|'claimed'|'resolved';owner:string|null;reason:string;at:number;action:string;
  recovery:Safety;snapshot:{drill:boolean;stableVersion:string;safety:Safety};resolution:string|null;
}
export interface Overview {
  revision:number;policy:Policy;step:{current:Step;next:Step|null;ready:boolean;blockers:string[];startedAt:number|null};
  versions:{variant:string;version:string;hash:string}[];drill:boolean;drillAvailable:boolean;live:boolean;
  stages:{stage:string;passed:boolean;status:string;reasons:string[];sampleCount:number|null}[];
  ab:AB;safety:Safety;shadow:{total:number;completed:number;live:number;failed:number;lastErrorCode:string|null};
  recent:Sample[];history:RecordEntry[];incidents:Incident[];warnings:{opened:number;ended:number|null}[];at:number;
  cohort:{stable:number;canary:number;whitelistExcluded:number};
}

const reasons:Record<string,[string,string]>={
  VERSIONS_REQUIRED:['先绑定两个不同版本。','Bind two different versions.'],
  CANDIDATE_BLOCKED:['这个构建已回滚，请绑定新构建。','Bind a new build after rollback.'],
  L1_REQUIRED:['L1 规则检查未通过。','L1 rule evidence is missing.'],
  L2_REQUIRED:['缺少匹配这两个版本的 L2 校准裁判结果。','L2 needs a calibrated judge for this version pair.'],
  L3_REQUIRED:['L3 需要完成计划中的所有多轮保持率验证。','L3 needs all planned multi-turn trials.'],
  security_REQUIRED:['应用安全检查未通过。','Application safety checks are pending.'],
  OBSERVE_24H:['当前阶段需观察满 24 小时。','Observe this step for at least 24 hours.'],
  SHADOW_FAILED:['影子请求有失败记录。','Shadow requests failed.'],
  SHADOW_SAMPLE_SHORT:['至少需要 '+defaults.shadowSamples+' 条真实影子样本。','At least '+defaults.shadowSamples+' live shadow samples are required.'],
  SAFETY_NOT_GREEN:['护栏证据不足或已越线。','Safety evidence is missing or breached.'],
  NO_ACTIVE_ROLLOUT:['尚无放量数据。','No rollout traffic yet.'],
  EXPERIMENT_WINDOW_NOT_FROZEN:['实验观察窗口仍在进行。','The experiment window is still open.'],
  EMPTY_AB_COHORT:['还没有符合条件的实验任务。','No eligible experiment tasks yet.'],
  RECOVERY_REQUIRED:['上次回滚还未完成恢复核验。','Verify recovery from the previous rollback first.'],
  AB_SAMPLE_UNDERPOWERED:['独立用户或任务数不足。','Too few independent users or tasks.'],
  AB_SAMPLE_RATIO_MISMATCH:['分流比例异常。','Unexpected allocation ratio.'],
  OVERLAPPING_USER_CLUSTERS:['有用户同时出现在两组中。','A user appears in both arms.'],
  AB_VARIANT_MISMATCH:['版本与实验绑定不一致。','Observed and assigned versions differ.'],
  AB_IMMATURE_OR_INVALID_TASK:['存在未完成或无效的任务。','Some tasks are incomplete or invalid.'],
  NOT_RANDOMIZED_AB:['仅在 50/50 阶段评估随机分流。','Randomized comparisons require the 50/50 step.'],
  AB_NO_GAIN:['没有足够证据证明候选版本更好。','There is no reliable improvement yet.'],
  GUARDRAIL_PROVENANCE_UNKNOWN:['缺少真实费用证据。','Verified cost data is missing.'],
  RECOVERY_EVIDENCE_REQUIRED:['稳定版的恢复样本不足，或护栏仍未恢复。','Stable traffic has not passed the recovery check.'],
};
export function explanation(code:string,t:Translate){
  return Object.hasOwn(reasons,code)?t(...reasons[code]):message(code,t)+' ('+code+')';
}
