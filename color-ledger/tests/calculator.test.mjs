import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseHTML} from 'linkedom';
import {indexedDB} from 'fake-indexeddb';
import {fresh,record,uid} from '../web/core.js';
import {readState,writeState} from '../web/db.js';

test('A merged shelf keeps history reusable, even with a large picker and no connection',async()=>{
  const {document,window:dom}=parseHTML(await readFile(new URL('../web/index.html',import.meta.url),'utf8'));
  const window=new EventTarget();
  window.scrollTo=()=>{};
  Object.assign(globalThis,{document,indexedDB,location:{hash:'#history'},window});
  Object.defineProperty(globalThis,'navigator',{value:{onLine:false},configurable:true});
  const timeout=globalThis.setTimeout;
  let deferred;
  globalThis.setTimeout=(fn,ms,...args)=>{
    if(ms===3500){deferred=fn;return 0;}
    const timer=timeout(fn,ms,...args);timer.unref();return timer;
  };
  const originalNow=Date.now;
  const click=async selector=>{
    const target=document.querySelector(selector);
    assert.ok(target,selector);
    target.dispatchEvent(new dom.Event('click',{bubbles:true}));
    await new Promise(resolve=>timeout(resolve,25));
  };
  dom.HTMLElement.prototype.showModal=function(){this.setAttribute('open','');};
  dom.HTMLElement.prototype.close=function(){this.removeAttribute('open');};
  const data=fresh(),original=data.products[0];
  data.draft.rows=[{id:uid(),product:original.id,amount:'1.5',unit:'oz'}];
  data.draft.charge='50';
  data.records.push(record(data));
  data.draft=fresh().draft;
  await writeState(data);
  // Resume a previously downloaded merge. The shared price rose after the match.
  const current={...original,id:uid(),price:16};
  const products=[current,data.products[1],...Array.from({length:65},(_,i)=>({...original,name:'Shade '+String(i+1).padStart(2,'0'),id:uid()}))];
  const db=await new Promise((resolve,reject)=>{
    const r=indexedDB.open('color-ledger',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  const remote=Object.fromEntries(products.map((product,i)=>[product.id,{id:product.id,product,revision:i+1}]));
  const meta={remote,cursor:products.length,token:'a'.repeat(43),pending:{},conflicts:{},deferredRemap:{[original.id]:current.id}};
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('state','readwrite');tx.objectStore('state').put(meta,'shared-shelf');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
  db.close();
  try{
    await import('../web/app.js');
    for(let i=0;i<50&&!deferred;i++)await new Promise(resolve=>timeout(resolve,10));
    assert.equal(typeof deferred,'function');
    Date.now=()=>originalNow()+4000;
    await deferred();
    const saved=await readState();
    assert.equal(saved.records[0].lines[0].productID,current.id);
    assert.equal(saved.records[0].lines[0].packagePrice,12);
    assert.equal(saved.records[0].total,9);
    assert.equal(document.querySelector('[data-quote="separate"]').textContent,'$59.00');
    await click('[data-action="reuse-record"]');
    assert.equal(document.querySelector('#total').textContent,'$12.00');
    assert.equal(document.querySelector('[data-quote="separate"]').textContent,'$62.00');
    await click('[data-action="add-row"]');
    assert.equal(document.querySelectorAll('.picker-item').length,50);
    await click('[data-action="more-picker"]');
    assert.equal(document.querySelectorAll('.picker-item').length,67);
    await click('[data-action="choose-product"][data-id="'+products.at(-1).id+'"]');
    assert.equal(document.querySelectorAll('.mix-row').length,2);
    assert.equal(document.querySelector('.price-options'),null);
  }finally{Date.now=originalNow;globalThis.setTimeout=timeout;}
});
