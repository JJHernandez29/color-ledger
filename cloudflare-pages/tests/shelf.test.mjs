import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {shelfAPI} from '../src/shelf-api.js';
import {reconcile,fingerprint,filteredProducts,SharedShelf} from '../../color-ledger/web/shelf.js';
const host='https://example.pages.dev';
const token=()=>Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
const product=()=>({id:crypto.randomUUID(),name:'Joico 6N',kind:'Color',price:12,size:2,unit:'oz',category:'Permanent'});
async function setup(){
  const db=new DatabaseSync(':memory:');db.exec(await readFile(new URL('../schema.sql',import.meta.url),'utf8'));
  const wrap=(sql,values=[])=>({bind:(...v)=>wrap(sql,v),run:async()=>({meta:{changes:Number(db.prepare(sql).run(...values).changes)}}),first:async()=>db.prepare(sql).get(...values),all:async()=>({results:db.prepare(sql).all(...values)})});
  const env={DB:{prepare:wrap,batch:async statements=>{db.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}}};
  const call=async(key,path='',body)=>shelfAPI(new Request(host+'/api/shelf'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+key,...(body?{origin:host,'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),env);
  return {db,call,env};
}
test('Private shelf creation, custom categories and isolated cross-device retrieval',async()=>{
  const {db,call}=await setup();try{
    const a=token(),b=token(),p=product();await call(a,'/create',{});await call(b,'/create',{});
    const saved=await(await call(a,'',{changes:[{id:p.id,op:crypto.randomUUID(),base:0,product:p}]})).json();assert.equal(saved.results[0].conflict,false);
    const otherDevice=await(await call(a)).json();assert.equal(otherDevice.items[0].product.category,'Permanent');assert.equal(otherDevice.items[0].product.name,'Joico 6N');
    assert.equal((await(await call(b)).json()).items.length,0);
    assert.equal((await call('')).status,401);assert.equal((await call(token())).status,404);
  }finally{db.close();}
});
test('Price edits, idempotent retries, conflicts and tombstones prevent silent lost changes',async()=>{
  const {db,call}=await setup();try{
    const key=token(),p=product();await call(key,'/create',{});
    const send=async(base,value)=> (await(await call(key,'',{changes:[{id:p.id,op:crypto.randomUUID(),base,product:value}]})).json()).results[0];
    const first=await send(0,p);const retry=await send(0,p);assert.equal(retry.conflict,false);
    const changed={...p,price:15};const second=await send(first.revision,changed);assert.equal(second.conflict,false);
    const stale=await send(first.revision,{...p,price:18});assert.equal(stale.conflict,true);assert.equal(stale.product.price,15);
    const removed=await send(second.revision,null);assert.equal(removed.conflict,false);assert.equal(removed.product,null);
    const resurrection=await send(first.revision,p);assert.equal(resurrection.conflict,true);assert.equal(resurrection.product,null);
    const delta=await(await call(key,'?after='+second.revision)).json();assert.equal(delta.items.length,1);assert.equal(delta.items[0].product,null);
  }finally{db.close();}
});
test('Changed-only paging and bounded validation work for larger shelves',async()=>{
  const {db,call}=await setup();try{
    const key=token();await call(key,'/create',{});
    for(let i=0;i<6;i++){const changes=Array.from({length:10},()=>{const p=product();return {id:p.id,op:crypto.randomUUID(),base:0,product:p};});assert.equal((await call(key,'',{changes})).status,200);}
    const first=await(await call(key)).json();assert.equal(first.items.length,50);assert.equal(first.more,true);
    const second=await(await call(key,'?after='+first.cursor)).json();assert.equal(second.items.length,10);assert.equal(second.more,false);
    assert.equal((await(await call(key,'?after='+second.cursor)).json()).items.length,0);
    const bad=product();bad.category='x'.repeat(61);assert.equal((await call(key,'',{changes:[{id:bad.id,op:crypto.randomUUID(),base:0,product:bad}]})).status,400);
  }finally{db.close();}
});
test('Offline reconciliation keeps local changes, flags real conflicts and recognizes acknowledgements',()=>{
  const p=product(),meta={remote:{},pending:{[p.id]:{id:p.id,op:crypto.randomUUID(),base:1,original:p,product:{...p,price:20}}},conflicts:{}};
  reconcile(meta,{id:p.id,revision:1,product:p});assert.equal(meta.pending[p.id].product.price,20);assert.equal(Object.keys(meta.conflicts).length,0);
  reconcile(meta,{id:p.id,revision:2,product:{...p,price:18}});assert.equal(meta.conflicts[p.id].product.price,18);assert.equal(meta.pending[p.id].product.price,20);
  reconcile(meta,{id:p.id,revision:3,product:{...p,price:20}});assert.equal(meta.pending[p.id],undefined);assert.equal(meta.conflicts[p.id],undefined);
});
test('Second-device merge deduplicates matching products and remaps calculation references',async()=>{
  const remote=product(),local={...remote,id:crypto.randomUUID()},remaps=[];
  const sync=new SharedShelf({products:()=>[local],apply:async(products,remap)=>{assert.equal(products.length,1);assert.equal(products[0].id,remote.id);remaps.push(remap);}});
  sync.meta={remote:{[remote.id]:{id:remote.id,product:remote,revision:1}},pending:{[local.id]:{id:local.id,base:0,product:local}},conflicts:{}};
  await sync.applyRemote();assert.equal(remaps[0][local.id],remote.id);assert.equal(Object.keys(sync.meta.pending).length,0);
});
test('Search works across names, types and custom categories',()=>{
  const a=product(),b={...product(),name:'20 vol',kind:'Developer',category:'Joico'};
  assert.equal(filteredProducts([a,b],'permanent').length,1);
  assert.equal(filteredProducts([a,b],'','kind:Developer')[0].name,'20 vol');
  assert.equal(filteredProducts([a,b],'','tag:Permanent')[0].name,'Joico 6N');
  assert.equal(filteredProducts([a,b],'no match').length,0);assert.equal(fingerprint({...a}),fingerprint(a));
});
test('Two independent devices sync offline edits, resolve conflicts and propagate deletions',async()=>{
  const {db,call}=await setup();
  const oldDocument=globalThis.document,oldNavigator=globalThis.navigator;
  globalThis.document={hidden:false};Object.defineProperty(globalThis,'navigator',{value:{onLine:true},configurable:true});
  try{
    const transport=async(path,options)=>{
      const key=options.headers.authorization.slice(7),suffix=path.replace('/api/shelf','');
      return call(key,suffix,options.body?JSON.parse(options.body):undefined);
    };
    const device=initial=>{
      let products=structuredClone(initial),saved;
      const client=new SharedShelf({products:()=>products,apply:async incoming=>{products=incoming;},fetcher:transport,storage:{load:async()=>saved,save:async value=>{saved=structuredClone(value);}}});
      client.schedule=()=>{};
      return {client,get:()=>products,edit:async update=>{const before=structuredClone(products);products=update(products);await client.changed(before);}};
    };
    const p=product(),a=device([p]),b=device([]);
    await a.client.create();await b.client.connect(a.client.meta.token);assert.equal(b.get()[0].price,12);
    navigator.onLine=false;await a.edit(list=>list.map(p=>({...p,price:15})));assert.equal(a.client.meta.pending[p.id].product.price,15);
    navigator.onLine=true;await a.client.sync(true);await b.client.sync(true);assert.equal(b.get()[0].price,15);
    navigator.onLine=false;await a.edit(list=>list.map(p=>({...p,price:18})));await b.edit(list=>list.map(p=>({...p,price:20})));
    navigator.onLine=true;await a.client.sync(true);await b.client.sync(true);assert.equal(b.client.conflicts.length,1);assert.equal(b.get()[0].price,20);
    await b.client.resolve(p.id,false);assert.equal(b.get()[0].price,18);
    await a.edit(()=>[]);await a.client.sync(true);await b.client.sync(true);assert.equal(b.get().length,0);
    assert.equal(Object.keys(b.client.meta.pending).length,0);
  }finally{db.close();globalThis.document=oldDocument;Object.defineProperty(globalThis,'navigator',{value:oldNavigator,configurable:true});}
});

function cachedShelf(products,items){
  return {
    token:token(),cursor:items.at(-1)?.revision||0,
    remote:Object.fromEntries(items.map(item=>[item.id,item])),
    pending:Object.fromEntries(products.map(p=>[p.id,{id:p.id,op:crypto.randomUUID(),base:0,original:null,product:p}])),
    conflicts:{}
  };
}

test('Rejoining with a deleted product needs an explicit decision even if an identical product exists',async()=>{
  const {db,call}=await setup();
  const oldDocument=globalThis.document,oldNavigator=globalThis.navigator;
  globalThis.document={hidden:false};Object.defineProperty(globalThis,'navigator',{value:{onLine:true},configurable:true});
  try{
    const key=token(),stale=product(),copy=product();
    await call(key,'/create',{});
    const send=(p,base,value)=>call(key,'',{changes:[{id:p.id,op:crypto.randomUUID(),base,product:value}]});
    const inserted=(await (await send(stale,0,stale)).json()).results[0];
    await send(stale,inserted.revision,null);
    await send(copy,0,copy);
    let products=[stale],writes=0;
    const client=new SharedShelf({
      products:()=>products,apply:async next=>{products=next;},
      storage:{save:async()=>{}},
      fetcher:async(path,options)=>{
        if(options.body)writes++;
        return call(options.headers.authorization.slice(7),path.replace('/api/shelf',''),options.body?JSON.parse(options.body):undefined);
      }
    });
    client.schedule=()=>{};
    await client.connect(key);
    assert.equal(writes,0);
    assert.equal(client.conflicts.length,1);
    assert.equal(client.conflicts[0].product,null);
    assert.deepEqual(client.meta.pending[stale.id].product,stale);
    await client.resolve(stale.id,false);
    assert.equal(client.conflicts.length,0);
    assert.equal(writes,0);
    assert.deepEqual(products,[copy]);
    assert.equal((await (await call(key)).json()).items.find(i=>i.id===stale.id).product,null);
  }finally{db.close();globalThis.document=oldDocument;Object.defineProperty(globalThis,'navigator',{value:oldNavigator,configurable:true});}
});

test('Deferred ID merges survive an offline restart and block switching until committed',async()=>{
  const local=product(),remote=product();
  let saved,rows=[local.id],list=[local];
  const storage={load:async()=>structuredClone(saved),save:async value=>{saved=structuredClone(value);}};
  const first=new SharedShelf({storage,products:()=>list,apply:async()=>false});
  first.meta=cachedShelf([local],[{id:remote.id,product:remote,revision:1}]);
  await first.applyRemote();
  assert.deepEqual(saved.deferredRemap,{[local.id]:remote.id});
  await assert.rejects(first.disconnect(),/applying/);
  await assert.rejects(first.connect(token()),/applying/);
  const second=new SharedShelf({
    storage,products:()=>list,fetcher:async()=>assert.fail('Offline recovery cannot use the network'),
    apply:async(incoming,remap)=>{
      rows=rows.map(key=>remap[key]||key);
      list=incoming;
    }
  });
  second.schedule=()=>{};
  await second.init();
  assert.deepEqual(rows,[remote.id]);
  assert.deepEqual(list,[remote]);
  assert.equal(saved.deferredRemap,undefined);
  await second.disconnect();
  await second.applyRemote(); // A stale timer may fire after disconnect.
  assert.equal(saved,null);
  assert.deepEqual(list,[remote]);
});

test('An edit before a deferred merge uses the shared ID and protects a concurrently changed price',async()=>{
  const local=product(),remote=product();
  let list=[local];
  const client=new SharedShelf({products:()=>list,apply:async()=>false,storage:{save:async()=>{}}});
  client.schedule=()=>{};
  client.meta=cachedShelf(list,[{id:remote.id,product:remote,revision:1}]);
  await client.applyRemote();
  reconcile(client.meta,{id:remote.id,product:{...remote,price:20},revision:2});
  list=[{...local,price:18}];
  await client.changed([local]);
  assert.deepEqual(Object.keys(client.meta.pending),[remote.id]);
  assert.deepEqual(client.meta.pending[remote.id].product,{...remote,price:18});
  assert.equal(client.conflicts[0].product.price,20);
  reconcile(client.meta,{id:remote.id,product:remote,revision:1});
  assert.equal(client.conflicts[0].product.price,20);
  assert.equal(client.meta.remote[remote.id].revision,2);
});

test('A thousand matching products are merged with a single pass over remote names',async()=>{
  let reads=0;
  const incoming=Array.from({length:1000},(_,index)=>{
    const name='Shade '+index;
    const p={...product(),get name(){reads++;return name;}};
    return {id:p.id,product:p,revision:index+1};
  });
  const local=incoming.map(({product:p},index)=>({...product(),name:'Shade '+index}));
  const client=new SharedShelf({products:()=>local,apply:async(next,remap)=>{
    assert.equal(next.length,incoming.length);
    assert.equal(Object.keys(remap).length,local.length);
    for(let index=0;index<local.length;index++)assert.equal(remap[local[index].id],incoming[index].id);
  }});
  client.meta=cachedShelf(local,incoming);
  await client.applyRemote();
  assert.ok(reads<=incoming.length*3,'Remote fields should be read a bounded number of times per product');
  assert.deepEqual(client.meta.pending,{});
});

test('A later write between commit and read cannot be acknowledged as our own price',async()=>{
  const {db,call,env}=await setup();
  try{
    const key=token(),p=product();
    await call(key,'/create',{});
    const batch=env.DB.batch;
    env.DB.batch=async statements=>{
      const results=await batch(statements);
      db.prepare('UPDATE shared_products SET data=?, revision=revision+1 WHERE id=?')
        .run(JSON.stringify({...p,price:16}),p.id);
      return results;
    };
    const result=await (await call(key,'',{changes:[{id:p.id,op:crypto.randomUUID(),base:0,product:p}]})).json();
    assert.equal(result.results[0].conflict,true);
    assert.equal(result.results[0].product.price,16);
  }finally{db.close();}
});
