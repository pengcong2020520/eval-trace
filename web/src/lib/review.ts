import type { Page, RedGreen } from './types';
import type { Translate } from './i18n';

export const queuePath='/api/v1/review/queue';
export const evaluatorPath='/api/v1/evaluators';
export const taxonomyPath='/api/v1/taxonomy';
export interface Category {id:string;name:string;description:string;mergedInto?:string|null}
export interface Saturation {
  totalConvergentReviews:number;minBase:number;consecutiveCleanReviews:number;windowSize:number;saturated:boolean;
}
export interface Taxonomy {items:Category[];saturation:Saturation}
export type Kind='single'|'pairwise';
export type Verdict='pass'|'fail'|'A'|'B'|'tie';
export interface Fields {
  verdict:Verdict|null;note:string;quote:string;failureId:string;check:'include'|'exclude'|'once'|'reference';phrase:string;correctedOutput:string;
}
export const emptyFields:Fields={verdict:null,note:'',quote:'',failureId:'',check:'include',phrase:'',correctedOutput:''};
export function verdictName(v:Verdict,t:Translate) {
  return ({pass:t('通过','Pass'),fail:t('未通过','Fail'),A:t('A 更好','Prefer A'),B:t('B 更好','Prefer B'),tie:t('持平','Tie')})[v];
}
interface Row {id:string;kind:Kind;hasDraft:number;prompt:string|null}
export interface Queue extends Page<Row> {categories:Category[];completed:number}
interface Material {
  messages:{role:'user'|'assistant';content:string}[]; outputs:string[]; truncated:boolean;
  followup?:{role:'user'|'assistant';content:string}[];
}
export interface Question extends Material {
  id:string;kind:Kind;independent:boolean;noReply:boolean[];binding:string;revision:number;draft:Partial<Fields>|null;
}
export interface Saved {id:string;undoMs:number;regressionId?:string;calibrationId?:string;tdd:RedGreen|null}
export interface Decision {
  id:string;kind:Kind;updatedMs:number;reviewerId:string;role:'primary'|'independent';verdict:Verdict;
  reviewStatus:'second_review'|'confirmed'|'disputed';effectiveFailureId:string|null;failureId:string|null;
  regressionSet:string|null;calibrationSet:string|null;
  traceId:string|null;otherTraceId:string|null;material:Material&{swap:boolean;spanId:string|null;otherSpanId:string|null};
  data:{fields:Fields;regressionId?:string;calibrationId?:string};
}
export interface Results extends Page<Decision> {saturation:Saturation}
export interface Publication {available:boolean;reasonCodes:string[];id?:string;evaluatorId?:string;total?:number}
export interface Evaluator {
  id:string;name:string;revision:number;rubric:string;config:{fewShotIds:string[]};publishedId:string|null;
}
export interface Evaluators {
  items:Evaluator[];configured:boolean;missing:string[];busy:boolean;publication:Publication;demo:boolean;limit:number;concurrency:number;
}
export type Cell='tp'|'fn'|'fp'|'tn';
export interface Observation {
  id:string;cell:Cell;humanPass:boolean;judgePass:boolean;input:string|null;output:string|null;quotes:string[];note:string|null;
}
export interface Matrix extends Record<Cell,number> {
  id:string;revision:number;createdMs:number;source:'cli'|'server'|'import';passed:number;reasons:string[];
  tpr:number|null;tnr:number|null;cohenKappa:number|null;
}
export interface Report extends Matrix {cases:Observation[];versionId:string|null;artifactSha256:string|null}
export interface Task {id:string;status:'running'|'failed'|'completed';total:number;completed:number;reasonCode?:string;calibrationId?:string}
export interface EvaluatorDetail extends Evaluator {calibrations:Matrix[];task:Task|null}
