import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/server.js';
import {fresh,dailyReport} from '../web/core.js';
const token='test-only-archive-token';
const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))).map(b=>b.toString(16).padStart(2,'0')).join('');
const request=query=>new Request('https://example.test/api/archive'+query,{headers:{'X-Color-Ledger-Archive-Token':token}});
test('Archive requires dedicated authorization even behind private Site dispatch',async()=>{
  assert.equal((await worker.fetch(request(''),{})).status,401);
  assert.equal((await worker.fetch(new Request('https://example.test/api/archive'),{ARCHIVE_SERVICE_TOKEN_SHA256:digest})).status,401);
});
test('Archive exports bounded pages of changed reports and preserves opaque cursors',async()=>{
  const report=dailyReport(fresh()),receivedAt=new Date().toISOString(),key='daily/'+'a'.repeat(64)+'/'+report.installation+'/'+report.day+'.json';let read=0;
  const env={ARCHIVE_SERVICE_TOKEN_SHA256:digest,BUCKET:{list:async options=>{assert.equal(options.limit,100);assert.equal(options.prefix,'daily/');return {objects:[{key,uploaded:new Date(receivedAt),size:600,etag:'e'}],truncated:true,cursor:'opaque-next'};},get:async()=>{read++;return {text:async()=>JSON.stringify({report,receivedAt})};}}};
  let response=await worker.fetch(request(''),env);assert.equal(response.status,200);const page=await response.json();assert.equal(page.reports.length,1);assert.equal(page.cursor,'opaque-next');assert.equal(read,1);
  response=await worker.fetch(request('?after=2099-01-01T00:00:00Z&through=2099-01-02T00:00:00Z'),env);assert.equal((await response.json()).reports.length,0);assert.equal(read,1);
});
test('Archive failure is retryable and input is bounded',async()=>{
  const env={ARCHIVE_SERVICE_TOKEN_SHA256:digest,BUCKET:{list:async()=>{throw new Error('Temporary outage');}}};
  assert.equal((await worker.fetch(request(''),env)).status,503);
  assert.equal((await worker.fetch(request('?after=not-a-date'),env)).status,400);
});
