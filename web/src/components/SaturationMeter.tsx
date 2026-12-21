import type { Saturation } from '../lib/review';
import { useLang } from '../lib/i18n';
import { Badge } from './Shared';
import styles from '../pages/Review.module.css';

export default function SaturationMeter({stats}:{stats:Saturation}) {
  const {t}=useLang();
  return <section className={styles.meter}>
    <div className="row spread wrap">
      <b className="small">{t('分类饱和度','Saturation')}</b>
      <Badge tone={stats.saturated?'good':'neutral'}>{stats.saturated?t('已饱和','Reached'):t('积累中','Collecting')}</Badge>
    </div>
    <div className="row spread quiet small">
      <span>{t('累计首审','Reviews')}</span>
      <span>{stats.totalConvergentReviews} / {stats.minBase}</span>
    </div>
    <progress aria-label={t('累计首审','Reviews')} value={stats.totalConvergentReviews} max={stats.minBase}/>
    <div className="row spread quiet small">
      <span>{t('分类连续稳定','Stable labels')}</span>
      <span>{stats.consecutiveCleanReviews} / {stats.windowSize}</span>
    </div>
    <progress aria-label={t('分类连续稳定','Stable labels')} value={stats.consecutiveCleanReviews} max={stats.windowSize}/>
  </section>;
}
