import type { Page } from './types';
export type Stage='L1'|'security'|'L2'|'L3';
export interface Interval {rate:number;low:number;high:number}
export interface Summary {
  failureCode?:string;
  validSamples?:number;
  samples:number;cases:number;passed:number|null;k:number;l1:Interval|null;passAtK:number|null;passHatK:number|null;
  p95Ms:number|null;tokens:number|null;cost:number|null;currency:string|null;
}
export interface Experiment {
  pairedSummary?:Summary;
  id:string;name:string;versionId:string|null;datasetSha256:string|null;agentId:string|null;agentVersion:string|null;
  agentHash:string|null;provider:string|null;provenance:string;repeatK:number;status:string;summary:Partial<Summary>;
  config:{groupId?:string;arm?:string;kind?:string;origin?:string;k?:number;admission?:string};createdMs:number;updatedMs:number;
  errorCode?:string;
}
export interface Runs extends Page<Experiment> {runtime:{mode:string;variants:string[];agentId:string};busy:boolean}
export interface CaseMetrics {
  planned?:number|null;reasons?:string[];
  id:string;title:string;traceId:string;inputHash:string|null;successes:number|null;total:number;passed:boolean|null;
  passRate:number|null;interval:Interval|null;passAtK:number|null;passHatK:number|null;elapsedMs:number|null;
  cost:number|null;currency:string|null;tokens:number|null;highVariance:boolean;disagreement:boolean;failureCode:string|null;
}
export interface RunDetail extends Experiment, Page<CaseMetrics> {}
export interface ComparisonRow {
  reasons:string[];
  id:string;bucket:string;before?:CaseMetrics|null;after?:CaseMetrics|null;
  paired:boolean;highVariance:boolean;disagreement:boolean;
}
export interface TestResult {
  pairs:number;method:string;status:string;
  discordant?:number;fixed?:number;regressed?:number;pValue?:number|null;
  delta?:number|null;low?:number|null;high?:number|null;
}
export interface Comparison extends Page<ComparisonRow> {
  baseline:Experiment;candidate:Experiment;k:number;statistics:Record<string,TestResult>;
  buckets:Record<string,number>;warnings:string[];admission:string;
}
export interface Trial {
  sourceTraceIds?:string[];
  id:string;itemKey:string;trialIndex:number;traceId:string;status:string;passed:number;elapsedMs:number|null;
  costAmount:number|null;costCurrency:string|null;result:{
    reasons?:string[];reportedStatus?:string|null;reportedTrialIndex?:number;revisionHistory?:string[];
    inputHash?:string;declaredInputHash?:string;reportedInputSha256?:string;inputBindingSha256?:string;scoringHash?:string;
    scoringEvidence?:Record<string,string>;
    title?:string;input:unknown;output:unknown;usage:Record<string,unknown>;totalTokens:number|null;passed:boolean;
    failureCode:string|null;failures:unknown[];checks:unknown[];roleSteps:unknown[];artifacts:unknown[];disagreement:boolean;
    stateRetentionPassed?:boolean;reportedTraceId?:string|null;assertions:unknown;traceIds:string[];tools:unknown[];
  };
}
export interface ComparisonCase {itemKey:string;baseline:Trial[];candidate:Trial[];paired:boolean;reasons:string[]}
export type Pair={baseline:string;candidate:string};
export const isActive=(status?:string)=>status==='running'||status==='queued';
