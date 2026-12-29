import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {generateKeyPair,exportJWK,SignJWT,createLocalJWKSet} from 'jose';
import {D1Bucket} from '../src/bucket.js';
import pages,{accessIdentity} from '../src/worker.js';
import original from '../../color-ledger/worker/server.js';
import {fresh,dailyReport} from '../../color-ledger/web/core.js';
import {indexedDB} from 'fake-indexeddb';
import {signedUploadHeaders} from '../src/device-client.js';
import {verifyDevice} from '../src/device-auth.js';

async function database(){
  const db=new DatabaseSync(':memory:');db.exec(await readFile(new URL('../schema.sql',import.meta.url),'utf8'));
  const env={prepare:sql=>({bind:(...values)=>({
    run:async()=>db.prepare(sql).run(...values),
    first:async()=>db.prepare(sql).get(...values),
    all:async()=>({results:db.prepare(sql).all(...values)})
  })})};
  return {db,env};
}
test('D1 adapter upserts reports, paginates without loss, and rejects invalid cursors',async()=>{
  const {db,env}=await database();try{
    const bucket=new D1Bucket(env);await bucket.put('daily/a','first');await bucket.put('daily/b','second');await bucket.put('daily/a','updated');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM archive_objects').get().n,2);
    assert.equal(await(await bucket.get('daily/a')).text(),'updated');
    const first=await bucket.list({prefix:'daily/',limit:1});assert.equal(first.objects.length,1);assert.equal(first.truncated,true);
    const second=await bucket.list({prefix:'daily/',limit:1,cursor:first.cursor});assert.equal(second.objects[0].key,'daily/b');assert.equal(second.truncated,false);
    await assert.rejects(bucket.list({prefix:'daily/',cursor:btoa('different/prefix')}));
  }finally{db.close();}
});
test('Existing tiny-report and PC archive contracts work with D1 storage',async()=>{
  const {db,env}=await database();try{
    const report=dailyReport(fresh()),token='test-only-archive-secret';
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))).map(b=>b.toString(16).padStart(2,'0')).join('');
    const runtime={BUCKET:new D1Bucket(env),ARCHIVE_SERVICE_TOKEN_SHA256:digest};
    const put=new Request('https://example.pages.dev/api/daily-report',{method:'POST',headers:{origin:'https://example.pages.dev','content-type':'application/json','oai-authenticated-user-id':'verified-access-user'},body:JSON.stringify(report)});
    assert.equal((await original.fetch(put,runtime)).status,200);
    const get=new Request('https://example.pages.dev/api/archive',{headers:{'x-color-ledger-archive-token':token}});
    const result=await(await original.fetch(get,runtime)).json();assert.equal(result.reports.length,1);assert.equal(result.reports[0].report.installation,report.installation);
  }finally{db.close();}
});
test('Pages stays closed until configured and rejects spoofed legacy identity headers',async()=>{
  const req=new Request('https://example.pages.dev/',{headers:{'oai-authenticated-user-id':'forged-user'}});
  assert.equal((await pages.fetch(req,{})).status,503);
  assert.equal((await pages.fetch(req,{CF_ACCESS_TEAM:'example',CF_ACCESS_AUD:'expected'})).status,401);
  const archive=new Request('https://example.pages.dev/api/archive');assert.equal((await pages.fetch(archive,{})).status,401);
});
test('Access verification validates signature, issuer, audience and expiry',async()=>{
  const {privateKey,publicKey}=await generateKeyPair('RS256'),jwk=await exportJWK(publicKey);jwk.kid='test-key';
  const keys=createLocalJWKSet({keys:[jwk]}),env={CF_ACCESS_TEAM:'example',CF_ACCESS_AUD:'expected'};
  const sign=async(aud='expected',expires='5m')=>new SignJWT({sub:'owner-123'}).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer('https://example.cloudflareaccess.com').setAudience(aud).setIssuedAt().setExpirationTime(expires).sign(privateKey);
  const req=token=>new Request('https://example.pages.dev/',{headers:{'cf-access-jwt-assertion':token}});
  assert.equal(await accessIdentity(req(await sign()),env,keys),'owner-123');
  await assert.rejects(accessIdentity(req(await sign('wrong')),env,keys));
  await assert.rejects(accessIdentity(req(await sign('expected','-5m')),env,keys));
  await assert.rejects(accessIdentity(req('not-a-jwt'),env,keys));
});
test('Public calculator opens without sign-in but report reads remain private',async()=>{
  const env={PUBLIC_CALCULATOR:'true',ASSETS:{fetch:async request=>{assert.equal(new URL(request.url).pathname,'/');return new Response('calculator');}}};
  const response=await pages.fetch(new Request('https://example.pages.dev/'),env);
  assert.equal(response.status,200);assert.equal(await response.text(),'calculator');
  assert.equal((await pages.fetch(new Request('https://example.pages.dev/api/daily-report'),env)).status,401);
  assert.equal((await pages.fetch(new Request('https://example.pages.dev/api/archive'),env)).status,401);
});
test('Browser signs summaries with a persistent local key; server rejects tampering and stale signatures',async()=>{
  globalThis.indexedDB=indexedDB;
  const body=JSON.stringify(dailyReport(fresh())),headers=await signedUploadHeaders(body);
  const request=(text=body,extra={})=>new Request('https://example.pages.dev/api/daily-report',{method:'POST',headers:{origin:'https://example.pages.dev',...headers,...extra},body:text});
  const identity=await verifyDevice(request(),body);assert.ok(identity.startsWith('device:'));
  const next=await signedUploadHeaders(body);assert.equal(next['x-color-ledger-key'],headers['x-color-ledger-key']);
  await assert.rejects(verifyDevice(request(body+' '),body+' '));
  await assert.rejects(verifyDevice(request(body,{'x-color-ledger-time':String(Date.now()-3600000)}),body));
  const {db,env:DB}=await database();
  try{
    const env={PUBLIC_CALCULATOR:'true',DB};
    assert.equal((await pages.fetch(request(body,{'oai-authenticated-user-id':'forged'}),env)).status,200);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM archive_objects').get().n,1);
    assert.equal((await pages.fetch(request(body+' '),env)).status,401);
    assert.equal((await pages.fetch(request(),env)).status,200);
    assert.equal((await pages.fetch(request(),env)).status,200);
    assert.equal((await pages.fetch(request(),env)).status,429);
    assert.equal(db.prepare('SELECT attempts FROM device_upload_budget').get().attempts,3);
    const unsigned=new Request('https://example.pages.dev/api/daily-report',{method:'POST',headers:{origin:'https://example.pages.dev','content-type':'application/json'},body});
    assert.equal((await pages.fetch(unsigned,env)).status,401);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM archive_objects').get().n,1);
  }finally{db.close();}
});
