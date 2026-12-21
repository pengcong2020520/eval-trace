import type { Kind, Split, RedGreen } from '../lib/types';
import { kinds, splits } from '../lib/types';
import type { Translate } from '../lib/i18n';
import { useLang } from '../lib/i18n';
import { Badge } from './Shared';

export const kindName=(kind:Kind,t:Translate)=>({
  regression:t('回归集','Regression'),capability:t('能力集','Capability'),calibration:t('校准集','Calibration'),mixed:t('混合集','Mixed'),
})[kind];
export const splitName=(value:Split,t:Translate)=>({
  regression:t('回归','Regression'),capability:t('能力','Capability'),train:t('训练集','Train'),dev:t('开发集','Dev'),test:t('测试集','Test'),
})[value];
export function SplitOptions({subset=splits}:{subset?:readonly Split[]}) {
  const {t}=useLang();
  return <>{subset.map(key=><option key={key} value={key}>{splitName(key,t)}</option>)}</>;
}
export function KindOptions() {
  const {t}=useLang();
  return <>{kinds.map(key=><option key={key} value={key}>{kindName(key,t)}</option>)}</>;
}
export function Verification({status}:{status:string}) {
  const {t}=useLang();
  const pass=status==='verified_red_green';
  return <Badge tone={pass?'good':status==='failed'?'bad':'neutral'} dot>
    {pass?t('验证通过','Verified'):status==='failed'?t('验证失败','Failed'):t('待验证','Unverified')}</Badge>;
}
export function RedGreenResult({result}:{result:RedGreen}) {
  const {t}=useLang();
  return <div className="column" data-testid="red-green" role="status">
    <div className="row wrap">
      <Badge tone={result.red.pass?'bad':'good'}>{result.red.pass?t('未拦住原回答','Original passed'):t('已拦住原回答','Original caught')}</Badge>
      <span>→</span>
      <Badge tone={result.green.pass?'good':'bad'}>{result.green.pass?t('修正后通过','Correction passed'):t('修正后仍失败','Correction failed')}</Badge>
    </div>
    {result.passed?<span className="positive small">{t('断言能区分错误和修正后的回答。','This assertion distinguishes the original from the correction.')}</span>:
      <div className="danger small break">{result.red.pass?t('原回答也会通过，请收紧断言。','Narrow the assertion. The original also passes.'):
        result.green.failures.join(' · ')||t('检查断言和两段回答。','Check the assertion and both responses.')}</div>}
  </div>;
}
