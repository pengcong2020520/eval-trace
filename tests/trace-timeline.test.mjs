import test from 'node:test';
import assert from 'node:assert/strict';
import { domain,organize,segments } from '../web/src/lib/waterfall.ts';

function spanTimeline(spans) {
  const bounds=domain(spans);
  return {extentMs:Number.isFinite(bounds.first)?bounds.length:null,rows:organize(spans).map(row=>{
    const {span}=row,bar=segments(span,bounds);
    return {...row,durationMs:bar?span.endMs-span.startMs:null,offsetMs:bar?span.startMs-bounds.first:null,
      leftPercent:bar?.x??null,widthPercent:bar?.w??null};
  })};
}

test('span timeline groups recorded parents, sorts siblings and keeps overlap on a shared scale', () => {
  const result = spanTimeline([
    { spanId: 'later', parentSpanId: 'root', startMs: 1400, endMs: 1900 },
    { spanId: 'child', parentSpanId: 'root', startMs: 1100, endMs: 1500 },
    { spanId: 'root', startMs: 1000, endMs: 2000 },
    { spanId: 'nested', parentSpanId: 'child', startMs: 1200, endMs: 1300 },
  ]);
  assert.deepEqual(result.rows.map((row) => [row.span.spanId, row.depth]), [['root', 0], ['child', 1], ['nested', 2], ['later', 1]]);
  assert.equal(result.extentMs, 1000);
  const child = result.rows[1];
  assert.equal(child.durationMs, 400); assert.equal(child.offsetMs, 100);
  assert.equal(child.leftPercent, 10); assert.equal(child.widthPercent, 40);
});

test('unavailable and reversed intervals have no geometry while a zero duration remains a point', () => {
  const result = spanTimeline([
    { spanId: 'missing' }, { spanId: 'reversed', startMs: 20, endMs: 10 },
    { spanId: 'text', startMs: '10', endMs: 20 }, { spanId: 'infinite', startMs: 0, endMs: Infinity },
    { spanId: 'negative', startMs: -1, endMs: 10 }, { spanId: 'point', startMs: 30, endMs: 30 },
  ]);
  assert.equal(result.extentMs, 0);
  for (const row of result.rows.filter((row) => row.span.spanId !== 'point')) {
    assert.equal(row.durationMs, null); assert.equal(row.leftPercent, null); assert.equal(row.widthPercent, null);
  }
  const point = result.rows.find((row) => row.span.spanId === 'point');
  assert.equal(point.durationMs, 0); assert.equal(point.widthPercent, 0);
  assert.equal(spanTimeline([{ spanId: 'missing' }]).extentMs, null);
});

test('missing, duplicate and cyclic parent references remain inspectable without invented ancestry', () => {
  const result = spanTimeline([
    { spanId: 'orphan', parentSpanId: 'absent' },
    { spanId: 'duplicate' }, { spanId: 'duplicate' }, { spanId: 'ambiguous', parentSpanId: 'duplicate' },
    { spanId: 'a', parentSpanId: 'b' }, { spanId: 'b', parentSpanId: 'a' },
    { spanId: 'self', parentSpanId: 'self' },
  ]);
  assert.equal(result.rows.length, 7);
  assert.equal(new Set(result.rows.map((row) => row.index)).size, 7);
  assert.match(result.rows.find((row) => row.span.spanId === 'orphan').note, /Parent not retained/);
  assert.match(result.rows.find((row) => row.span.spanId === 'ambiguous').note, /Parent ambiguous/);
  assert.match(result.rows.find((row) => row.span.spanId === 'self').note, /Cyclic parent/);
  assert.ok(result.rows.some((row) => ['a', 'b'].includes(row.span.spanId) && /Cyclic parent/.test(row.note)));
});

test('a child outside its recorded parent is shown with a warning and its actual duration', () => {
  const result = spanTimeline([{ spanId: 'root', startMs: 100, endMs: 200 }, { spanId: 'child', parentSpanId: 'root', startMs: 50, endMs: 250 }]);
  assert.equal(result.extentMs, 200);
  assert.equal(result.rows[1].durationMs, 200);
  assert.equal(result.rows[1].widthPercent, 100);
  assert.match(result.rows[1].note, /Outside parent interval/);
});
