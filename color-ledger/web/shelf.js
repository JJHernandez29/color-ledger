export const fingerprint=p=>p?JSON.stringify({name:p.name,kind:p.kind,price:p.price,size:p.size,unit:p.unit,category:p.category||''}):'null';
export const filteredProducts=(products,query='',category='all')=>products.filter(p=>(category==='all'||category==='kind:'+p.kind||category==='tag:'+(p.category||''))&&(!query||[p.name,p.kind,p.category||''].join(' ').toLowerCase().includes(query.toLowerCase()))).sort((a,b)=>a.name.localeCompare(b.name));
const clone=value=>structuredClone(value);
const id=()=>crypto.randomUUID();
export function reconcile(meta,item){
  if(meta.remote[item.id]?.revision>item.revision)return;
  const pending=meta.pending[item.id];
  meta.remote[item.id]=item;
  if(!pending||fingerprint(pending.product)===fingerprint(item.product)){
    delete meta.pending[item.id];
    delete meta.conflicts[item.id];
  }else if(pending.base>0&&!meta.conflicts[item.id]&&fingerprint(pending.original)===fingerprint(item.product)){
    pending.base=item.revision;
  }else{
    // A new connection has no baseline. A tombstone is a real deletion even
    // though both the unknown baseline and the deleted product are null.
    meta.conflicts[item.id]=item;
  }
}
function open(){return new Promise((resolve,reject)=>{const r=indexedDB.open('color-ledger',1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('state'))r.result.createObjectStore('state');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function load(){const db=await open();try{return await new Promise((resolve,reject)=>{const r=db.transaction('state').objectStore('state').get('shared-shelf');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}finally{db.close();}}
async function save(value){const db=await open();try{await new Promise((resolve,reject)=>{const tx=db.transaction('state','readwrite');tx.objectStore('state').put(clone(value),'shared-shelf');tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});}finally{db.close();}}
export class SharedShelf {
  constructor({products,apply,notify=()=>{},fetcher=(...args)=>fetch(...args),storage={load,save},idle=()=>true}){this.products=products;this.apply=apply;this.notify=notify;this.fetcher=fetcher;this.storage=storage;this.idle=idle;this.meta=null;this.busy=false;this.timer=null;this.last=0;this.retries=0;this.message='';this.writes=Promise.resolve();}
  async init(){
    this.meta=await this.storage.load()||null;
    // Reapply a downloaded merge after an interrupted editing session, even offline.
    if(this.meta?.deferredRemap)await this.applyRemote();
    this.schedule();
  }
  async persist(){const snapshot=clone(this.meta);this.writes=this.writes.catch(()=>{}).then(()=>this.storage.save(snapshot));await this.writes;}
  get connected(){return !!this.meta?.token;}
  get conflicts(){return this.meta?Object.values(this.meta.conflicts):[];}
  get link(){return this.connected?location.origin+'/#shelf='+this.meta.token:'';}
  async request(path,body,token=this.meta.token){const response=await this.fetcher(path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',priority:'low',signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error(response.status===404?'Shared shelf not found.':'Shelf sync paused. Try again online.');return response.json();}
  checkSwitch(){
    if(this.busy)throw new Error('Wait for the current sync to finish.');
    if(this.meta?.deferredRemap)throw new Error('Wait for the product changes to finish applying.');
    if(this.meta&&(Object.keys(this.meta.pending).length||this.conflicts.length))throw new Error('Sync or review your changes first.');
  }
  async connect(token,create=false){
    if(this.connecting)throw new Error('Wait for the current sync to finish.');
    this.checkSwitch();
    token=token.trim();if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw new Error('Paste the complete shared shelf link or code.');
    this.connecting=true;
    try{
      // Keep the existing shelf active until the new link has been validated.
      if(create)await this.request('/api/shelf/create',{},token);
      else await this.request('/api/shelf?after=0',undefined,token);
      this.checkSwitch();
      this.meta={token,cursor:0,remote:{},pending:{},conflicts:{}};
      for(const p of this.products())this.meta.pending[p.id]={id:p.id,op:id(),base:0,original:null,product:clone(p)};
      await this.persist();
      await this.flush();
    }finally{this.connecting=false;}
  }
  async create(){const bytes=crypto.getRandomValues(new Uint8Array(32));const token=btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');await this.connect(token,true);}
  async changed(before){
    if(!this.connected)return;
    const old=new Map(before.map(p=>[p.id,p])),current=new Map(this.products().map(p=>[p.id,p]));
    for(const localID of new Set([...old.keys(),...current.keys()])){
      const product=current.get(localID)||null,previous=old.get(localID)||null;
      if(fingerprint(previous)===fingerprint(product))continue;
      const key=this.meta.deferredRemap?.[localID]||localID;
      const existing=this.meta.pending[key],remote=this.meta.remote[key];
      const original=existing?existing.original:previous;
      this.meta.pending[key]={id:key,op:id(),base:existing?.base??remote?.revision??0,original:clone(original),product:product?{...clone(product),id:key}:null};
      // Compare the version actually on screen to updates received while editing.
      if(remote&&(!existing||this.meta.conflicts[key]))reconcile(this.meta,remote);
    }
    await this.persist();this.message='Changes saved on this device';this.notify();this.schedule(2500);
  }
  async applyRemote(fromSync=false){
    // A delayed callback can fire after disconnect or during a paged download.
    const meta=this.meta;
    if(!meta||(!fromSync&&(this.busy||this.connecting)))return;
    const local=this.products(),remap={...meta.deferredRemap},list=new Map();
    const candidates=Object.values(meta.pending).filter(p=>p.base===0&&p.product&&!meta.remote[p.id]&&!meta.conflicts[p.id]);
    const matches=new Map();
    for(const item of Object.values(meta.remote)){
      if(!item.product)continue;
      list.set(item.id,clone(item.product));
      // Index only stable products. A local edit or deletion can change a match.
      if(candidates.length&&!meta.pending[item.id]&&!meta.conflicts[item.id]){
        const signature=fingerprint(item.product);
        if(!matches.has(signature))matches.set(signature,item.id);
      }
    }
    for(const pending of candidates){
      const same=matches.get(fingerprint(pending.product));
      if(!same)continue;
      delete meta.pending[pending.id];
      remap[pending.id]=same;
    }
    for(const pending of Object.values(meta.pending)){
      if(pending.product)list.set(pending.id,clone(pending.product));
      else list.delete(pending.id);
    }
    // An empty map still marks a deferred price change or deletion. Keep it
    // with the cursor until the ledger callback has safely applied the merge.
    const previouslyDeferred=!!meta.deferredRemap;
    meta.deferredRemap=remap;
    const applied=await this.apply([...list.values()],remap,local);
    if(applied!==false)delete meta.deferredRemap;
    if(!fromSync&&this.connected&&(previouslyDeferred||applied===false))await this.persist();
  }
  schedule(delay=300000){clearTimeout(this.timer);if(!this.connected||document.hidden||!navigator.onLine)return;this.timer=setTimeout(()=>this.sync(),Math.max(delay,30000-(Date.now()-this.last)));}
  async flush(){
    if(this.busy||!this.connected)return;
    for(let round=0;round<1000;round++){
      await this.sync(true);
      if(this.retries||this.conflicts.length||!Object.keys(this.meta.pending).length||!navigator.onLine||document.hidden)break;
      // Explicit setup / Sync now drains a large initial shelf without concurrent transfers.
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  }
  async sync(force=false){
    if(!this.connected||this.busy)return;if(!navigator.onLine){this.message='Offline · changes will sync later';this.notify();return;}
    if(!force&&document.hidden)return;
    if(!force&&Date.now()-this.last<30000){this.schedule(30000);return;}
    if(!force&&!this.idle()){this.schedule(30000);return;}
    this.busy=true;this.message='Syncing products…';this.notify();
    try{
      let more=true;for(let page=0;more&&page<100;page++){
        const data=await this.request('/api/shelf?after='+this.meta.cursor);
        for(const item of data.items)reconcile(this.meta,item);
        this.meta.cursor=data.cursor;more=data.more;
        if(more&&page===99)throw new Error('Shelf is large. Sync again to continue.');
      }
      await this.applyRemote(true);
      const outgoing=[];
      for(const pending of Object.values(this.meta.pending).filter(p=>!this.meta.conflicts[p.id])){
        const next=clone(pending),batch=[...outgoing,next].map(({id,op,base,product})=>({id,op,base,product}));
        if(outgoing.length===10||new TextEncoder().encode(JSON.stringify({changes:batch})).length>7500)break;
        outgoing.push(next);
      }
      if(outgoing.length){
        const response=await this.request('/api/shelf',{changes:outgoing.map(({id,op,base,product})=>({id,op,base,product}))});
        for(const item of response.results){
          const pending=this.meta.pending[item.id],sent=outgoing.find(p=>p.op===item.op);
          this.meta.remote[item.id]=item;
          if(item.conflict){this.meta.conflicts[item.id]=item;continue;}
          if(pending?.op===sent?.op){delete this.meta.pending[item.id];delete this.meta.conflicts[item.id];}
          else if(pending){pending.base=item.revision;pending.original=item.product;}
        }
        await this.applyRemote(true);
      }
      await this.persist();this.retries=0;this.message=this.conflicts.length?'Review product changes':Object.keys(this.meta.pending).length?'More products waiting to sync':'Products up to date';
    }catch(error){this.retries++;this.message=error.message;await this.persist().catch(()=>{});}
    finally{this.busy=false;this.last=Date.now();this.notify();this.schedule(this.retries?Math.min(1800000,30000*2**this.retries):Object.keys(this.meta.pending).length?30000:300000);}
  }
  async resolve(key,useLocal){if(this.busy||this.connecting)throw new Error('Wait for sync to finish.');const pending=this.meta.pending[key],remote=this.meta.conflicts[key];if(!pending||!remote)return;if(useLocal){pending.base=remote.revision;pending.original=remote.product;pending.op=id();}else delete this.meta.pending[key];delete this.meta.conflicts[key];await this.applyRemote();await this.persist();await this.sync(true);}
  async disconnect(){
    if(this.connecting)throw new Error('Wait for sync to finish.');
    this.checkSwitch();
    clearTimeout(this.timer);
    this.meta=null;
    await this.persist();
    this.notify();
  }
}
