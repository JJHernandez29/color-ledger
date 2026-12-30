const uuid=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
const answer=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
export function validProduct(p,id){
  if(!p||p.id!==id||!uuid(id)||typeof p.name!=='string'||!p.name.trim()||p.name.length>150||
    !['Color','Developer','Bleach','Other'].includes(p.kind)||!['g','oz','ml','floz'].includes(p.unit)||
    typeof p.price!=='number'||!Number.isFinite(p.price)||p.price<0||p.price>1e6||
    typeof p.size!=='number'||!Number.isFinite(p.size)||p.size<=0||p.size>1e6||
    (p.category!==undefined&&(typeof p.category!=='string'||p.category.length>60)))throw new Error('Invalid product');
  return {id,name:p.name.trim(),kind:p.kind,price:p.price,size:p.size,unit:p.unit,...(p.category?.trim()?{category:p.category.trim()}:{}),...(p.example?{example:true}:{})};
}
async function bounded(request){
  const reader=request.body?.getReader();if(!reader)throw new Error('Missing body');
  let size=0;const parts=[];while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>8192){await reader.cancel();throw new Error('Too large');}parts.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function shelfAPI(request,env){
  const url=new URL(request.url),token=(request.headers.get('authorization')||'').replace(/^Bearer /,'');
  if(!/^[A-Za-z0-9_-]{43}$/.test(token))return answer({error:'A shared shelf link is required.'},401);
  if(!env.DB)return answer({error:'Shelf storage unavailable.'},503);
  if(request.method!=='GET'&&(request.headers.get('origin')!==url.origin||!request.headers.get('content-type')?.startsWith('application/json')))return answer({error:'Invalid request origin or format.'},403);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))).map(b=>b.toString(16).padStart(2,'0')).join('');
  let shelf=await env.DB.prepare('SELECT revision FROM shared_shelves WHERE token_hash=?').bind(hash).first();
  if(url.pathname==='/api/shelf/create'&&request.method==='POST'){
    if(!shelf)await env.DB.prepare('INSERT INTO shared_shelves(token_hash,revision,created_at) VALUES (?,0,?) ON CONFLICT(token_hash) DO NOTHING').bind(hash,new Date().toISOString()).run();
    return answer({ok:true});
  }
  if(!shelf)return answer({error:'Shared shelf not found. Check the link.'},404);
  if(request.method==='GET'){
    const after=Number(url.searchParams.get('after')||0);
    if(!Number.isSafeInteger(after)||after<0)return answer({error:'Invalid shelf cursor.'},400);
    const result=await env.DB.prepare('SELECT id,data,revision,deleted FROM shared_products WHERE shelf_hash=? AND revision>? ORDER BY revision LIMIT 51').bind(hash,after).all();
    const rows=result.results||[],shown=rows.slice(0,50);
    return answer({items:shown.map(r=>({id:r.id,product:r.deleted?null:JSON.parse(r.data),revision:r.revision})),more:rows.length>50,cursor:shown.length?shown.at(-1).revision:after});
  }
  if(request.method!=='POST')return answer({error:'Method not allowed.'},405);
  let changes;try{
    ({changes}=await bounded(request));
    if(!Array.isArray(changes)||!changes.length||changes.length>10)throw new Error();
    for(const c of changes){if(!uuid(c.id)||!uuid(c.op)||!Number.isSafeInteger(c.base)||c.base<0)throw new Error();if(c.product!==null)c.product=validProduct(c.product,c.id);}
  }catch{return answer({error:'Invalid product changes.'},400);}
  const results=[];
  for(const c of changes){
    const content=c.product===null?'':JSON.stringify(c.product),deleted=c.product===null?1:0;
    const write=c.base===0?
      env.DB.prepare('INSERT INTO shared_products(shelf_hash,id,data,revision,deleted) SELECT ?,?,?,revision,? FROM shared_shelves WHERE token_hash=? ON CONFLICT(shelf_hash,id) DO NOTHING').bind(hash,c.id,content,deleted,hash):
      env.DB.prepare('UPDATE shared_products SET data=?,deleted=?,revision=(SELECT revision FROM shared_shelves WHERE token_hash=?) WHERE shelf_hash=? AND id=? AND revision=?').bind(content,deleted,hash,hash,c.id,c.base);
    await env.DB.batch([env.DB.prepare('UPDATE shared_shelves SET revision=revision+1 WHERE token_hash=?').bind(hash),write]);
    const current=await env.DB.prepare('SELECT id,data,revision,deleted FROM shared_products WHERE shelf_hash=? AND id=?').bind(hash,c.id).first();
    const item=current?{id:current.id,product:current.deleted?null:JSON.parse(current.data),revision:current.revision}:{id:c.id,product:null,revision:0};
    // An identical retry is acknowledged even when its original revision has advanced.
    const same=JSON.stringify(item.product)===JSON.stringify(c.product);
    // Another device can commit between our batch and the read. Never acknowledge
    // its newer revision as our own edit, even when the first write succeeded.
    results.push({...item,op:c.op,conflict:!same});
  }
  return answer({results});
}
