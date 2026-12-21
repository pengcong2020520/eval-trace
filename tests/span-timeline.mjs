import { domain,organize,segments } from '../web/src/lib/waterfall.ts';

export function spanTimeline(spans) {
  const bounds=domain(spans);
  return {extentMs:Number.isFinite(bounds.first)?bounds.length:null,rows:organize(spans).map(row=>{
    const {span}=row,bar=segments(span,bounds);
    return {...row,durationMs:bar?span.endMs-span.startMs:null,offsetMs:bar?span.startMs-bounds.first:null,
      leftPercent:bar?.x??null,widthPercent:bar?.w??null};
  })};
}
