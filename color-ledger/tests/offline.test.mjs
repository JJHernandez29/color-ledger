import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
test('Offline cache installs every app asset and opens cached shell without network; APIs bypass cache',async()=>{
  const events={},stored=new Map(),requested=[];let offline=false;
  const cache={put:async(k,v)=>stored.set(k,v),match:async k=>stored.get(k)};
  const context={URL,console,caches:{open:async()=>cache},self:{location:{origin:'https://example.test'},clients:{claim:async()=>{}},skipWaiting:async()=>{},addEventListener:(type,fn)=>events[type]=fn},fetch:async(path)=>{if(offline)throw new Error('Network disabled');if(path==='/offline.html')throw new Error('Pages redirects .html');requested.push(path);return new Response(path==='/'?'<dialog id="picker-dialog"></dialog>':path,{status:200});}};
  vm.runInNewContext(await readFile(new URL('../web/sw.js',import.meta.url),'utf8'),context);
  let installing;events.install({waitUntil:p=>installing=p});await installing;
  assert.equal(stored.size,10);assert.ok(stored.has('/offline.html'));assert.ok(stored.has('/sync-policy.js'));assert.ok(stored.has('/apple-touch-icon.png'));
  assert.equal(requested.at(-1),'/');assert.equal(stored.has('/shelf.js'),true);
  for(const path of requested){const file=path==='/'?'index.html':path.slice(1);await readFile(new URL('../web/'+file,import.meta.url));}
  offline=true;let response;
  events.fetch({request:{url:'https://example.test/',method:'GET',mode:'navigate'},respondWith:p=>response=p});
  assert.equal(await (await response).text(),'<dialog id="picker-dialog"></dialog>');
  let intercepted=false;events.fetch({request:{url:'https://example.test/api/daily-report',method:'POST'},respondWith:()=>intercepted=true});assert.equal(intercepted,false);
  events.fetch({request:{url:'https://example.test/signin-with-chatgpt',method:'GET',mode:'navigate'},respondWith:()=>intercepted=true});assert.equal(intercepted,false);
});
