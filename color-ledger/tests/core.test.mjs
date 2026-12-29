import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh,cost,number,record,resolve,validate,dailyReport,syncDue,dayKey,pricingTotals } from '../web/core.js';
const sample=()=>{const d=fresh();d.draft.rows=d.products.map(p=>({id:crypto.randomUUID(),product:p.id,amount:'1.5',unit:'oz'}));return d;};
test('Screenshot example: color $9 + developer $0.4545 = $9.45',()=>{const r=record(sample());assert.equal(r.lines[0].cost,9);assert.ok(Math.abs(r.lines[1].cost-15/33)<1e-12);assert.equal(r.total,9.45);});
test('Both service pricing methods: $50 + $9.45 = $59.45, or $50 including products with $40.55 left',()=>{
  const d=sample();d.draft.charge='50';const saved=record(d),totals=pricingTotals(saved.total,saved.charge);
  assert.deepEqual(totals,{products:9.45,service:50,separate:59.45,included:50,afterMaterials:40.55});
  assert.equal(saved.total,9.45);assert.equal(saved.charge,50);assert.equal(saved.calculationVersion,2);
  d.records.push(saved);assert.deepEqual(validate(JSON.parse(JSON.stringify(d))),d);
});
test('Pricing handles cents, zero service, missing service, negative margin and invalid amounts',()=>{
  assert.equal(pricingTotals(0.1,'0.20').separate,0.3);
  assert.equal(pricingTotals(9.454545,'50').separate,59.45);
  assert.equal(pricingTotals(9.45,'0').separate,9.45);
  assert.equal(pricingTotals(9.45,'0').included,0);
  assert.equal(pricingTotals(9.45,'5').afterMaterials,-4.45);
  assert.equal(pricingTotals(9.45,'').separate,null);
  assert.throws(()=>pricingTotals(9.45,'abc'));
  assert.throws(()=>pricingTotals(-1,'50'));
});
test('Legacy saved records remain readable and keep their original product and service amounts',()=>{
  const d=sample();d.draft.charge='50';const saved=record(d);delete saved.calculationVersion;d.records=[saved];
  assert.equal(validate(d).records[0].total,9.45);assert.equal(validate(d).records[0].charge,50);
});
test('Many products, duplicate products, and removed rows use current rows only',()=>{const d=sample();for(let i=0;i<8;i++)d.draft.rows.push({...d.draft.rows[0],id:crypto.randomUUID()});assert.equal(resolve(d).length,10);assert.equal(record(d).total,81.45);d.draft.rows.splice(0,9);assert.equal(record(d).total,9);d.draft.rows=[];assert.throws(()=>resolve(d));});
test('Price edits change draft but never saved snapshots',()=>{const d=sample(),r=record(d);d.records.push(r);d.products[0].price=20;assert.equal(record(d).total,15.45);assert.equal(r.total,9.45);assert.equal(r.lines[0].packagePrice,12);assert.equal(validate(d),d);});
test('Weight and volume conversions stay separate',()=>{const p={price:12,size:2,unit:'oz'};assert.ok(Math.abs(cost(p,42.5242846875,'g')-9)<1e-10);assert.throws(()=>cost(p,1,'floz'));assert.throws(()=>cost(p,1,'ml'));assert.equal(cost({price:10,size:100,unit:'ml'},10,'ml'),1);assert.ok(Math.abs(cost({price:10,size:1,unit:'floz'},29.5735295625,'ml')-10)<1e-10);});
test('Invalid values and zero package sizes fail closed',()=>{for(const n of ['','-1','1x','1e3','Infinity','1.2.3'])assert.throws(()=>number(n));assert.equal(number('1,5'),1.5);assert.throws(()=>cost({price:10,size:0,unit:'g'},1,'g'));assert.throws(()=>cost({price:-1,size:10,unit:'g'},1,'g'));const d=sample();d.draft.rows[0].amount='0';assert.throws(()=>record(d));});
test('Rounding occurs after summing raw product costs',()=>{const d=sample();d.products[0].price=.01;d.products[0].size=3;d.draft.rows=Array.from({length:3},()=>({id:crypto.randomUUID(),product:d.products[0].id,amount:'1',unit:'oz'}));assert.equal(record(d).total,.01);});
test('Backup round-trip and corrupted backups',()=>{const d=sample();d.records.push(record(d));assert.deepEqual(validate(JSON.parse(JSON.stringify(d))),d);let bad=structuredClone(d);bad.records[0].lines[0].cost=42;assert.throws(()=>validate(bad));bad=structuredClone(d);bad.products[0].id=bad.products[1].id;assert.throws(()=>validate(bad));bad=structuredClone(d);bad.draft.rows[0].product=crypto.randomUUID();assert.throws(()=>validate(bad));});
test('Daily summary excludes client data, product names and formulas',()=>{const d=sample();d.draft.client='PRIVATE CLIENT';d.draft.notes='PRIVATE NOTES';d.products[0].name='PRIVATE PRODUCT';d.records.push(record(d));const report=dailyReport(d);assert.ok(!JSON.stringify(report).includes('PRIVATE'));assert.equal(report.calculations,1);assert.equal(report.materialCost,9.45);assert.equal(report.usage[0].grams,42.5243);});
test('Daily reports use rolling 30-day snapshots and local calendar scheduling',()=>{const d=sample(),now=new Date('2026-11-06T12:00:00Z');d.records=[record(d,new Date(now-31*86400000)),record(d,new Date(now-86400000))];assert.equal(dailyReport(d,now).calculations,1);assert.ok(syncDue(d,now));d.sync.lastDay=dayKey(now);assert.ok(!syncDue(d,now));assert.ok(syncDue(d,new Date(now.getTime()+86400000)));d.sync.enabled=false;assert.ok(!syncDue(d,now));});
