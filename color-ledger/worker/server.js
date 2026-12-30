// ASSET_BUNDLE is inserted by scripts/build.mjs. No dependencies at runtime.
const ASSET_BUNDLE = {};
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const nonnegative = (value,max=1e12) => typeof value==='number' && Number.isFinite(value) && value>=0 && value<=max;
const integer = value => Number.isSafeInteger(value) && value>=0 && value<=1e9;
const exactKeys=(object,keys)=>object && typeof object==='object' && !Array.isArray(object) && Object.keys(object).sort().join(',')===[...keys].sort().join(',');
export function validateReport(report) {
  if(!exactKeys(report,['version','appVersion','installation','day','periodDays','calculations','materialCost','productCount','usage','interactions']) ||
    report.version!==1 || !['1.0.0','1.1.0','1.2.0','1.3.0','1.4.0','1.5.0'].includes(report.appVersion) || !uuid(report.installation) ||
     typeof report.day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(report.day) ||
     !Number.isFinite(Date.parse(report.day)) || new Date(report.day).toISOString().slice(0,10)!==report.day ||
     report.periodDays!==30 || !integer(report.calculations) || !nonnegative(report.materialCost) || !integer(report.productCount) ||
     !Array.isArray(report.usage) || report.usage.length!==4 ||
     !exactKeys(report.interactions,['productsAdded','productsEdited','productsDeleted','rowsAdded','rowsRemoved']) ||
     !Object.values(report.interactions).every(integer)) throw new Error('Invalid report');
  const kinds=['Color','Developer','Bleach','Other'];
  for(let i=0;i<4;i++){
    const item=report.usage[i];
    if(!exactKeys(item,['kind','lines','cost','grams','milliliters']) || item.kind!==kinds[i] || !integer(item.lines) ||
       !nonnegative(item.cost) || !nonnegative(item.grams) || !nonnegative(item.milliliters))throw new Error('Invalid category');
  }
  const time=Date.parse(report.day), now=Date.now();
  if(time>now+86400000 || time<now-366*86400000)throw new Error('Report date outside allowed range');
  return report;
}
async function boundedJSON(request){
  if(Number(request.headers.get('content-length'))>2048)throw new Error('Too large');
  const reader=request.body?.getReader();if(!reader)throw new Error('Missing body');
  const chunks=[];let length=0;
  while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>2048){await reader.cancel();throw new Error('Too large');}chunks.push(value);}
  const combined=new Uint8Array(length);let offset=0;for(const chunk of chunks){combined.set(chunk,offset);offset+=chunk.length;}
  return JSON.parse(new TextDecoder().decode(combined));
}
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff'}});
export default {
  async fetch(request,env){
    const url=new URL(request.url);
    if(url.pathname==='/api/archive'){
      if(request.method!=='GET')return json({error:'Method not allowed'},405);
      const token=request.headers.get('x-color-ledger-archive-token');
      const digest=token?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))).map(b=>b.toString(16).padStart(2,'0')).join(''):'';
      // Dedicated archive access also requires the private Site's platform service credential.
      if(!env.ARCHIVE_SERVICE_TOKEN_SHA256 || digest!==env.ARCHIVE_SERVICE_TOKEN_SHA256)return json({error:'Archive authorization required'},401);
      if(!env.BUCKET)return json({error:'Storage unavailable'},503);
      const after=url.searchParams.get('after')||'1970-01-01T00:00:00.000Z';
      const through=url.searchParams.get('through')||new Date().toISOString();
      const cursor=url.searchParams.get('cursor')||undefined;
      if(!Number.isFinite(Date.parse(after))||!Number.isFinite(Date.parse(through))||Date.parse(after)>Date.parse(through)||
         (cursor && cursor.length>4096))return json({error:'Invalid archive window'},400);
      try{
        const page=await env.BUCKET.list({prefix:'daily/',limit:100,...(cursor?{cursor}:{})});
        const reports=[];
        // Bounded reads, no request fan-out, no deletes. R2 cursor pagination is opaque.
        for(const item of page.objects){
          const uploaded=new Date(item.uploaded).getTime();
          if(uploaded<Date.parse(after)||uploaded>Date.parse(through))continue;
          if(!/^daily\/[a-f0-9]{64}\/[a-f0-9-]{36}\/\d{4}-\d{2}-\d{2}\.json$/i.test(item.key))continue;
          if(item.size>8192)throw new Error('Oversized stored report');
          const object=await env.BUCKET.get(item.key);if(!object)continue;
          const text=await object.text();if(new TextEncoder().encode(text).length>8192)throw new Error('Oversized stored report');
          const value=JSON.parse(text);
          reports.push({key:item.key,etag:item.etag,uploadedAt:new Date(item.uploaded).toISOString(),...value});
        }
        return json({version:1,reports,cursor:page.truncated?page.cursor:null,through});
      }catch{return json({error:'Archive retrieval failed. Retry without advancing checkpoint.'},503);}
    }
    // Sites dispatch enforces owner-only access before this Worker is reached.
    if(url.pathname==='/api/daily-report'){
      if(!request.headers.get('oai-authenticated-user-id'))return json({error:'Sign in to send your summary.'},401);
      const userID=request.headers.get('oai-authenticated-user-id');
      const userHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(userID)))).map(b=>b.toString(16).padStart(2,'0')).join('');
      if(request.method==='POST'){
        if(request.headers.get('origin')!==url.origin)return json({error:'Invalid origin'},403);
        if(!request.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required'},415);
        let report;try{report=validateReport(await boundedJSON(request));}catch{return json({error:'Invalid summary'},400);}
        if(!env.BUCKET)return json({error:'Summary storage is unavailable. Try again later.'},503);
        const receivedAt=new Date().toISOString();
        try{
          // Stable key makes retries idempotent. These are rolling snapshots, not additive events.
          await env.BUCKET.put(`daily/${userHash}/${report.installation}/${report.day}.json`,JSON.stringify({report,receivedAt}),{httpMetadata:{contentType:'application/json'}});
          return json({ok:true,receivedAt,day:report.day});
        }catch{return json({error:'Could not save summary. Retry later.'},503);}
      }
      if(request.method==='GET'){
        const installation=url.searchParams.get('installation'),day=url.searchParams.get('day');
        if(!uuid(installation)||!/^\d{4}-\d{2}-\d{2}$/.test(day||''))return json({error:'Invalid request'},400);
        if(!env.BUCKET)return json({error:'Storage unavailable'},503);
        const stored=await env.BUCKET.get(`daily/${userHash}/${installation}/${day}.json`);
        return stored?new Response(await stored.text(),{headers:{'content-type':'application/json','cache-control':'private, no-store'}}):json({error:'Not found'},404);
      }
      return json({error:'Method not allowed'},405);
    }
    if(url.pathname.startsWith('/api/'))return json({error:'Not found'},404);
    if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method not allowed',{status:405});
    const path=url.pathname==='/'?'/index.html':url.pathname,asset=ASSET_BUNDLE[path];
    if(!asset)return new Response('Not found',{status:404});
    const body=asset.encoding==='base64'?Uint8Array.from(atob(asset.body),c=>c.charCodeAt(0)):asset.body;
    return new Response(request.method==='HEAD'?null:body,{headers:{
      'content-type':asset.type,'cache-control':path==='/sw.js'?'no-cache':'private, no-cache',
      'x-content-type-options':'nosniff','referrer-policy':'same-origin',
      'content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
      ...(path==='/sw.js'?{'service-worker-allowed':'/'}:{})
    }});
  }
};
