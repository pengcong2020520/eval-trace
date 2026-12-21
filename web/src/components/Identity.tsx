import type { ReactNode } from 'react';
import { Badge } from './Shared';
import { useLang } from '../lib/i18n';
import type { Tone } from './Shared';

export function Logo({size=30}:{size?:number}) {
  return <svg role="img" aria-label="Eval Trace" width={size} height={size} viewBox="0 0 36 36" fill="none">
    <rect width="36" height="36" rx="10" fill="#08786f"/>
    <path d="M8 11h20M8 18h14m-14 7h8" stroke="#fff" strokeWidth="2.65" strokeLinecap="round"/>
    <path d="M17 25h5l5-7" stroke="#93e9d8" strokeWidth="2.5" strokeLinecap="round"/>
    <circle cx="27" cy="18" r="2.5" fill="#a5f2dd"/>
  </svg>;
}
export function AIIcon({size=25}:{size?:number}) {
  return <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" fill="none">
    <rect width="28" height="28" rx="8" fill="#e1f3ef"/>
    <path d="m7 13 7-4 7 4v5l-7 4-7-4Zm0 0 7 4 7-4m-7 4v5m0-16v3" stroke="#08786f" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
    <circle cx="14" cy="6" r="1.5" fill="#08786f"/>
  </svg>;
}
export function EvidenceBadge({source}:{source?:string|null}) {
  const {t}=useLang();
  const evidence:Record<string,[Tone,ReactNode]>={
    'live-model':['good',t('真实模型','Live model')],
    'unverified':['neutral',t('来源待核验','Unverified')],
    'external-agent':['info',t('外部上报','External')],
    'quality-gate':['purple',t('质量门禁','Gate')],
    'application-boundary-contract':['neutral',t('应用边界测试','Boundary tests')],
    'legacy-job':['neutral',t('历史任务','Archive')],
    'simulation':['purple',t('模拟对话','Simulation')],
    'diagnostic_only':['info',t('仅供诊断','Diagnostic')],
    'pending':['neutral',t('采集中','Collecting')],
  };
  const entry = /fixture|replay/.test(source ?? '') ? ['neutral',t('回放','Replay')] as const : evidence[source ?? ''];
  return <Badge tone={entry?.[0]}>{entry?.[1] ?? source ?? t('来源未知','Unknown source')}</Badge>;
}
