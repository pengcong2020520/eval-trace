import { lazy, Suspense } from 'react';
import { useLang } from '../lib/i18n';
import { go, useQueryState } from '../lib/router';
import { useWorkspace } from '../lib/context';
import { Busy, Tabs } from '../components/Shared';
import ReviewQueue from '../components/ReviewQueue';
import styles from './Review.module.css';

const JudgeAlignment=lazy(()=>import('../components/JudgeAlignment'));
const FailureTaxonomy=lazy(()=>import('../components/FailureTaxonomy'));
const ReviewResults=lazy(()=>import('../components/ReviewResults'));
const BadCases=lazy(()=>import('../components/BadCases'));
const sections=['queue','badcases','align','taxonomy','results'] as const;
type Section=typeof sections[number];

export default function ReviewAlignPage(){
  const {t}=useLang(),{get}=useQueryState(),admin=useWorkspace().user.role==='admin';
  const tab=admin?sections.find(section=>section===get('tab'))??'queue':'queue';
  const names:Record<Section,string>={badcases:t('异常分诊','Bad cases'),queue:t('标注队列','Queue'),align:t('裁判校准','Judge alignment'),
    taxonomy:t('失效分类','Taxonomy'),results:t('标注成果','Results')};
  return <div className={'page '+(tab==='queue'?styles.fixed:'')}>
    <div className={'page-head wrap '+styles.header}>
      <h1>{admin?t('审核与校准','Review & Align'):t('盲审队列','Blind review')}</h1>
      {admin&&<Tabs items={sections.map(key=>[key,names[key]] as const)} current={tab}
        choose={id=>go('review',{tab:id==='queue'?null:id})} label={t('审核视图','Review views')}/>}
    </div>
    <Suspense fallback={<Busy/>}>
      {tab==='badcases'?<BadCases/>:tab==='align'?<JudgeAlignment/>:tab==='taxonomy'?<FailureTaxonomy/>:tab==='results'?<ReviewResults/>:<ReviewQueue/>}
    </Suspense>
  </div>;
}
