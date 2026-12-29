import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh, record, dailyReport } from '../web/core.js';
import { SYNC_LIMITS, allowance, startAttempt, preparePayload, reportSignature, cooperativeReport, SyncDeferred } from '../web/sync-policy.js';

function fixture(count=1) {
  const data=fresh();data.draft.rows=data.products.map(p=>({id:crypto.randomUUID(),product:p.id,amount:'1.5',unit:'oz'}));
  data.records=Array.from({length:count},()=>record(data));return data;
}
test('Summary stays below 2 KiB even with a large ledger; private fields never transmitted',async()=>{
  const data=fixture(1500);data.records[0].client='PRIVATE NAME';data.records[0].notes='SECRET';
  const report=await cooperativeReport(data,{wait:async()=>{}}),payload=preparePayload(report);
  assert.ok(payload.bytes<2048);assert.ok(payload.bytes>0);assert.ok(!payload.body.includes('PRIVATE'));assert.ok(!payload.body.includes('SECRET'));
  assert.equal(report.calculations,1500);assert.deepEqual(report,dailyReport(data,new Date()));
  assert.throws(()=>preparePayload({...report,extra:'x'.repeat(2048)}));
});
test('Cooperative report uses one pass and yields with at least an equal rest period',async()=>{
  const data=fixture(200),pauses=[];let elapsed=0;
  const report=await cooperativeReport(data,{clock:()=>elapsed++,wait:async ms=>pauses.push(ms)});
  assert.equal(report.calculations,200);assert.ok(pauses.length>10);assert.ok(pauses.every(ms=>ms>=SYNC_LIMITS.sliceMs));
  assert.deepEqual(report.usage,dailyReport(data).usage);
});
test('Interaction or hidden/offline state pauses preparation before a network attempt',async()=>{
  let running=true,yields=0;
  await assert.rejects(cooperativeReport(fixture(200),{canRun:()=>running,clock:()=>0,wait:async()=>{yields++;running=false;}}),SyncDeferred);
  assert.equal(yields,1);
  await assert.rejects(cooperativeReport(fixture(),{canRun:()=>false}),SyncDeferred);
});
test('Retries have cooldowns, persist across restarts, and cannot exceed 3 attempts per day',()=>{
  const sync=fresh().sync,t=new Date('2026-11-06T12:00:00');
  startAttempt(sync,900,t);assert.equal(sync.attempts,1);assert.equal(sync.bytesSent,900);
  assert.equal(allowance(sync,new Date(+t+60000)).allowed,false);assert.throws(()=>startAttempt(sync,900,new Date(+t+60000)));
  const afterRestart=JSON.parse(JSON.stringify(sync));
  const t2=new Date(+t+15*60000);startAttempt(afterRestart,900,t2);
  const t3=new Date(+t2+60*60000);startAttempt(afterRestart,900,t3);
  assert.equal(allowance(afterRestart,new Date(+t3+6*60*60000)).exhausted,true);
  assert.equal(afterRestart.bytesSent,2700);assert.equal(afterRestart.attempts,3);
  const tomorrow=new Date('2026-11-07T12:00:00');assert.equal(allowance(afterRestart,tomorrow).allowed,true);
  startAttempt(afterRestart,800,tomorrow);assert.equal(afterRestart.bytesSent,800);assert.equal(afterRestart.attempts,1);
});
test('Unchanged reports have the same signature on another calendar day',()=>{
  const report=dailyReport(fresh());assert.equal(reportSignature(report),reportSignature({...report,day:'2026-11-07',appVersion:'1.2.0'}));
  assert.notEqual(reportSignature(report),reportSignature({...report,calculations:1}));
});
