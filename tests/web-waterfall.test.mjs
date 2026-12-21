import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domain, organize, visible, segments } from '../web/src/lib/waterfall.ts';

function span(spanId,parentSpanId=null,elapsedMs=50){
  return {spanId,parentSpanId,startMs:100,elapsedMs,ttftMs:10,decodeMs:40,attributes:{}};
}
test('span tree keeps late, orphaned and cyclic records inspectable without recursion',()=>{
  const tree=organize([span('child','root'),span('root'),span('orphan','missing'),span('a','b'),span('b','a')]);
  assert.deepEqual(tree.map(n=>n.span.spanId),['root','child','orphan','a','b']);
  assert.deepEqual(tree.filter(n=>n.broken).map(n=>n.span.spanId),['orphan','a']);
  assert.deepEqual(visible(tree,new Set(['root'])).map(n=>n.span.spanId),['root','orphan','a','b']);
  const deep=Array.from({length:30000},(_,i)=>span(String(i),i?String(i-1):null));
  assert.equal(visible(organize(deep),new Set(['0'])).length,1);
});
test('TTFT and decode use bounded elapsed time and do not invent missing timings',()=>{
  const generation=span('g'),untimed={...span('unknown'),attributes:{'timing.unavailable':true},startMs:0};
  const bounds=domain([generation,untimed]);
  assert.deepEqual(bounds,{first:100,length:50});
  assert.deepEqual(segments(generation,bounds),{x:0,w:100,pre:20,decode:80});
  assert.deepEqual(segments({...generation,decodeMs:1000},bounds),{x:0,w:100,pre:20,decode:80});
  assert.deepEqual(segments({...generation,ttftMs:60},bounds),{x:0,w:100,pre:0,decode:0});
  assert.equal(segments(untimed,bounds),null);
  assert.equal(segments(span('n',null,null),bounds),null);
});
