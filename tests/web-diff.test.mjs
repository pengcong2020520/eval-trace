import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff, collapse } from '../web/src/lib/diff.ts';
const recover=(rows,key)=>rows.filter(row=>row[key]!==undefined).map(row=>row[key]).join('\n');

test('line diff keeps duplicate lines, empty lines, non-ASCII text and both original orders',()=>{
  const text='前言\n一\n二\n\n二\n末尾\n',other='前言\n一\n新\n\n二\n末尾\n改动';
  const {rows}=lineDiff(text,other);
  assert.equal(recover(rows,'left'),text);assert.equal(recover(rows,'right'),other);
  assert.equal(rows.filter(row=>row.kind==='same').length,5);
  assert.equal(lineDiff('','only').rows[0].kind,'insert');
  assert.equal(lineDiff('removed','').rows[0].kind,'delete');
  assert.deepEqual(lineDiff('','').rows,[]);
});
test('folds preserve changed lines and offset, with bounded alignment for large outputs',()=>{
  const repeated='prefix\n'.repeat(60);
  const {rows}=lineDiff(repeated+'one\n'+repeated,repeated+'two\n'+repeated);
  const result=collapse(rows);
  assert.equal(result.filter(b=>b.skip).length,2);
  assert.ok(result.some(b=>b.left==='one'&&b.right==='two'));
  assert.deepEqual(result.flatMap(b=>b.skip??[b]),rows);
  const left='aaaa\n'.repeat(1400),right='bbbb\n'.repeat(1400);
  const bounded=lineDiff(left,right);assert.equal(bounded.coarse,true);
  assert.equal(recover(bounded.rows,'left'),left);assert.equal(recover(bounded.rows,'right'),right);
});
