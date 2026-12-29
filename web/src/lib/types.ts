import type { Role } from './router';
import type { Analysis, Related } from './diagnosis';

export interface User {id:string;username:string;role:Role}
export interface Health {
  mode: 'replay'|'native'|'external'; version: string; authMode: 'demo'|'preprovisioned';
  availableVariants: string[]; evidenceMode: string; capabilities?:{regressionExample?:boolean};
}
export interface Page<T> {items:T[];limit:number;offset:number;total:number}
export interface TraceRow {
  traceId:string; name:string; status:string; source:string; provenance:string; environment:string;
  agentId:string|null; agentVersion:string|null; sessionId:string|null; inputPreview:string;outputPreview:string;
  model:string|null; elapsedMs:number|null; startMs:number|null; createdMs:number; ttftMs:number|null;
  inputTokens:number|null;outputTokens:number|null; spanCount:number; pinned:number;
  minScore:number|null; hasBloat:number; truncated:number; errorCode:string|null;failedLayer?:string|null;
}
export interface TraceList extends Page<TraceRow> { facets: Record<string,{value:string;count:number}[]> }
export interface Score {
  id:string; targetId:string;targetType:string;source:string;name:string;value:number|null;
  label:string|null; explanation:string|null; evidence:unknown;
}
export interface Span {
  traceId:string;spanId:string;parentSpanId:string|null;name:string;kind:string;status:string;
  startMs:number|null;endMs:number|null;elapsedMs:number|null;ttftMs:number|null;decodeMs:number|null;
  errorCode:string|null;statusMessage:string|null;payloadBytes:number;truncated:number;model:string|null;
  inputTokens:number|null;outputTokens:number|null;input:unknown;output:unknown;attributes:Record<string,unknown>;
  links:{traceId?:string;spanId?:string}[];costAmount:number|null;costCurrency:string|null;
}
export interface Receipt {
  evaluator:string; rubric:string; receiptId:string; scope:'request'|'session'; turns:number;
  focusTraceId:string; status:string; max:number; quote?:string;
  checks:{id:string;applicable?:boolean;score?:number;threshold?:number;passed?:boolean}[];
}
export interface RequestEvaluation {
  evidenceHash?:string; complete:boolean; gates:Record<string,unknown>[]; session:Receipt|null;
}
export interface Trace extends TraceRow {
  evaluation?:RequestEvaluation; localJudge?:boolean;
  analysis?:Analysis; related?:Related;
  input:unknown;output:unknown;metadata:Record<string,unknown>;endMs:number|null;queueWaitMs:number|null;
  scores:Score[]; spans:Span[]; datasets:{id:string;slug:string;name:string}[];
  tags:string[];costAmount:number|null;costCurrency:string|null;parentTraceId?:string;
  cachedInputTokens:number|null;reasoningTokens:number|null;experimentId?:string;
}
export const splits=['regression','capability','train','dev','test'] as const;
export type Split=typeof splits[number];
export const kinds=['regression','capability','calibration','mixed'] as const;
export type Kind=typeof kinds[number];
export interface Dataset {
  id:string;slug:string;name:string;kind:Kind;description:string;itemCount:number;updatedMs:number;
  latestVersion:number|null;
}
export interface Snapshot {
  id:string; datasetId:string; version:number;contentSha256:string;itemCount:number;
  splitCounts:Record<string,number>;notes:string;createdMs:number;
}
export interface Collection extends Dataset { versions:Snapshot[] }
export interface Sample {
  replayable?:boolean;
  id:string;itemKey:string;split:Split;tags:string[];input:unknown;expected:unknown;assertions:Record<string,unknown>;
  sourceTraceId:string|null;sourceSpanId:string|null;status:string;tddStatus:string;versionId:string|null;
  tier:string|null;caseType:string|null;
}
export interface RedGreen {
  passed:boolean;reasonCode:string|null;
  red:{pass:boolean;failures:string[]};green:{pass:boolean;failures:string[]};
}
