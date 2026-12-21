import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';

const api=(base,token)=>(path,body,status=200,method=body?'POST':'GET')=>request(base,'/api/v1'+path,{token,body,method,status});
const path='/review/queue';
const envelope=({binding,revision},fields)=>({binding,revision,fields});
const wrong={verdict:'fail',failureId:'F1',note:'Missing date',phrase:'May 12',check:'include',correctedOutput:'May 12',quote:'tomorrow'};
const good={verdict:'pass',note:'Acceptable'};
const example={traceId:'hidden-id',spanId:'s',model:'hidden-model',
  input:{messages:[{role:'system',content:'hidden-prompt'},{role:'user',content:'When?'}],gold:'hidden-gold'},
  output:{messages:[{role:'assistant',content:'tomorrow'}],labels:['hidden-verdict']},
  metadata:{owner:'hidden-owner',score:0},scores:[{name:'hidden-score',value:0}]};
async function setup({baseUrl,dataDir}) {
  const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
  db.exec("UPDATE users SET role='reviewer' WHERE username='bob'");
  const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
  const review=api(baseUrl,(await login(baseUrl,'bob')).token);
  await admin('/traces',example);
  return {admin,review,db};
}

test('blind roles only see source chat, partial drafts are isolated, immutable regression and undo are atomic',async()=>{
  await withApplication(async context=>{
    const {admin,review,db}=await setup(context);
    try {
      const queued=await admin(path,{traceId:example.traceId});
      const item=path+'/'+queued.id;
      assert.equal((await admin(path,{traceId:example.traceId})).duplicate,true);
      const listing=await review(path);
      assert.equal(listing.total,1);
      assert.equal(listing.items[0].prompt,'When?');
      assert.doesNotMatch(JSON.stringify(listing),/hidden-|tomorrow|gold|verdict/i);
      const old=await admin(item);
      const material=await review(item);
      assert.deepEqual(material.messages,[{role:'user',content:'When?'}]);
      assert.deepEqual(material.outputs,['tomorrow']);
      assert.doesNotMatch(JSON.stringify(material),/hidden-|score|owner|model|verdict/i);
      for(const url of ['/taxonomy','/traces','/experiments','/review/results','/keys','/datasets']) await review(url,undefined,403);
      await review(path,{traceId:'hidden-id'},403);
      await review(item+'/draft',envelope(old,wrong),409);
      const draft=await review(item+'/draft',envelope(material,wrong));
      assert.equal(draft.revision,1);
      assert.equal((await admin(item)).draft,null);
      const next=await review(item);
      assert.deepEqual(next.draft,wrong);
      const preview=await review(item+'/verify',envelope(next,{verdict:'fail',check:'include',phrase:'tomorrow',correctedOutput:'May 12'}));
      assert.equal(preview.tdd.passed,false);
      assert.equal(preview.tdd.red.pass,true);
      assert.equal((await review(item)).revision,next.revision);
      assert.equal((await admin('/review/results')).total,0);
      await review(item+'/submit',envelope(material,wrong),409);
      await review(item+'/submit',envelope(next,{...wrong,phrase:'tomorrow'}),422);
      await review(item+'/submit',envelope(next,{...wrong,quote:'made up'}),422);
      await review(item+'/submit',envelope(next,{...wrong,failureId:'F99'}),400);
      assert.equal((await review(item+'/verify',envelope(next,wrong))).tdd.passed,true);
      const saved=await review(item+'/submit',envelope(next,wrong));
      assert.equal(saved.tdd.passed,true);
      assert.equal(saved.regressionId,undefined);assert.equal(saved.undoMs,5000);
      assert.equal((await review(path)).total,0);
      await admin(item+'/undo',{id:saved.id},404);
      const sets=(await admin('/datasets')).items;
      assert.equal(sets.length,2);
      const set='/datasets/'+sets.find(d=>d.kind==='regression').id;
      const regression=(await admin(set+'/items')).items[0];
      assert.equal(regression.tddStatus,'verified_red_green');
      assert.equal(regression.status,'reviewed');
      const result=(await admin('/review/results')).items[0];
      assert.equal(result.regressionSet,sets.find(d=>d.kind==='regression').id);
      assert.equal(result.calibrationSet,sets.find(d=>d.kind==='calibration').id);
      await admin(set+'/versions',{},409);
      await admin(set+'/items/'+regression.id,{},409,'DELETE');
      assert.equal((await admin('/review/results')).saturation.totalConvergentReviews,1);
      assert.equal((await review(item+'/undo',{id:saved.id})).undone,true);
      assert.equal((await admin('/review/results')).saturation.totalConvergentReviews,0);
      assert.equal((await admin(set+'/items')).total,0);
      assert.equal(db.prepare("SELECT count(*) n FROM scores WHERE source='human'").get().n,0);
      assert.equal((await review(path)).total,1);
    } finally {db.close();}
  });
});

test('second review hides first answers, prevents stale submission and respects the undo deadline',async()=>{
  await withApplication(async context=>{
    const {db,admin,review}=await setup(context);
    try {
      await admin('/taxonomy',{name:'Clarity'});
      const item=path+'/'+(await admin(path,{traceId:example.traceId})).id;
      const before=await review(item);
      const first=await admin(item+'/submit',envelope(await admin(item),{...wrong,failureId:'F6'}));
      db.prepare('UPDATE review_decisions SET updated_ms=updated_ms-5100 WHERE id=?').run(first.id);
      await admin(item+'/undo',{id:first.id},409);
      await admin(item,undefined,409);
      await review(item+'/submit',envelope(before,good),409);
      const next=await review(item);
      assert.equal(next.independent,true);
      assert.doesNotMatch(JSON.stringify(next),/"F6"|Missing date|May 12|hidden-/i);
      const last=await review(item+'/submit',envelope(next,good));
      assert.equal(last.status,undefined);
      assert.equal((await admin('/review/results')).items[0].reviewStatus,'disputed');
      await review(item+'/undo',{id:last.id});
      const material=await review(item);
      await review(item+'/submit',envelope(material,{verdict:'fail',note:'Too vague'}));
      assert.equal((await admin('/review/results')).items[0].reviewStatus,'confirmed');
      assert.equal((await review(path)).total,0);
    } finally {db.close();}
  });
});

test('a closing user message stays visible without entering the answer or its regression input',async()=>{
  await withApplication(async context=>{
    const {admin,db}=await setup(context);
    try {
      const messages=[{role:'user',content:'When?'},{role:'assistant',content:'Tomorrow morning.'},
        {role:'user',content:'What time?'},{role:'assistant',content:'Around ten.'},{role:'user',content:'Thanks'}];
      await admin('/traces',{traceId:'conversation',spanId:'s',input:'When?',output:{messages}});
      const item=path+'/'+(await admin(path,{traceId:'conversation'})).id;
      const material=await admin(item);
      assert.deepEqual(material.messages,messages.slice(0,3));
      assert.deepEqual(material.outputs,['Around ten.']);
      assert.deepEqual(material.followup,[messages.at(-1)]);
      await admin(item+'/submit',envelope(material,good));
      const row=db.prepare('SELECT input_json,expected_json FROM dataset_items').get();
      assert.deepEqual(JSON.parse(row.input_json),{messages:messages.slice(0,3)});
      assert.equal(JSON.parse(row.expected_json).candidateOutput,'Around ten.');
    } finally {db.close();}
  });
});

test('a transcript with no reply can be reviewed without inventing calibration text',async()=>{
  await withApplication(async context=>{
    const {admin,db}=await setup(context);
    try {
      await admin('/traces',{traceId:'silent',spanId:'s',output:{messages:[{role:'user',content:'Just saying hi'}]}});
      const item=path+'/'+(await admin(path,{traceId:'silent'})).id;
      const material=await admin(item);
      assert.deepEqual(material.noReply,[true]);
      assert.equal(material.outputs[0],'');
      await admin(item+'/submit',envelope(material,good));
      assert.equal(db.prepare('SELECT count(*) n FROM dataset_items').get().n,0);
    } finally {db.close();}
  });
});

test('pairwise order is stable, input-matched and never leaks identities or flips scores',async()=>{
  await withApplication(async context=>{
    const {admin,review,db}=await setup(context);
    try {
      await admin('/traces',{...example,traceId:'hidden-alternative',output:'next Thursday'});
      await admin('/traces',{...example,traceId:'hidden-mismatch',input:'different question'});
      await admin(path,{traceId:example.traceId,otherTraceId:'hidden-mismatch'},409);
      const item=path+'/'+(await admin(path,{traceId:example.traceId,otherTraceId:'hidden-alternative'})).id;
      const pair=await review(item);
      assert.equal(pair.kind,'pairwise');
      assert.deepEqual(pair.outputs,(await review(item)).outputs);
      assert.doesNotMatch(JSON.stringify(pair),/hidden-|swap/);
      await review(item+'/submit',envelope(pair,{verdict:pair.outputs[0]==='tomorrow'?'A':'B',note:'More direct'}));
      const source=await admin('/traces/hidden-id');
      assert.equal(source.scores.find(s=>s.source==='human').value,1);
      assert.equal((await admin('/datasets')).items.length,0);
    } finally {db.close();}
  });
});
