import { createRemoteJWKSet, jwtVerify } from 'jose';
import existingServer, {validateReport} from '../../color-ledger/worker/server.js';
import { D1Bucket } from './bucket.js';
import {verifyDevice} from './device-auth.js';
import {shelfAPI} from './shelf-api.js';

const keySets=new Map();
export async function accessIdentity(request,env,keys) {
  if(!/^[a-z0-9-]+$/.test(env.CF_ACCESS_TEAM||'') || !env.CF_ACCESS_AUD)throw new Error('Access configuration required');
  const issuer=`https://${env.CF_ACCESS_TEAM}.cloudflareaccess.com`;
  const token=request.headers.get('Cf-Access-Jwt-Assertion');
  if(!token)throw new Error('Sign-in required');
  if(!keys){if(!keySets.has(issuer))keySets.set(issuer,createRemoteJWKSet(new URL(issuer+'/cdn-cgi/access/certs')));keys=keySets.get(issuer);}
  const {payload}=await jwtVerify(token,keys,{issuer,audience:env.CF_ACCESS_AUD,algorithms:['RS256']});
  if(typeof payload.sub!=='string'||!payload.sub)throw new Error('User identity required');
  return payload.sub;
}
const json=(error,status)=>new Response(JSON.stringify({error}),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
export default {
  async fetch(request,env,ctx){
    const url=new URL(request.url);
    if(url.pathname==='/api/shelf'||url.pathname==='/api/shelf/create')return shelfAPI(request,env);
    // Dedicated PC credential authenticates archive requests. Configure the Access gateway
    // with a service-token policy for the PC as well; never put this credential in the UI.
    if(url.pathname==='/api/archive')return existingServer.fetch(request,{...env,BUCKET:env.DB?new D1Bucket(env.DB):undefined},ctx);
    const publicCalculator=env.PUBLIC_CALCULATOR==='true';
    let identity, body;
    if(publicCalculator && url.pathname.startsWith('/api/')){
      if(url.pathname!=='/api/daily-report'||request.method!=='POST')return json('Report reading requires the private archive credential.',401);
      if(request.headers.get('origin')!==url.origin)return json('Invalid origin',403);
      if(!request.headers.get('content-type')?.startsWith('application/json'))return json('JSON required',415);
      if(!env.DB)return json('Report storage unavailable',503);
      const reader=request.body?.getReader();if(!reader)return json('Missing summary',400);
      let size=0;const chunks=[];
      while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>2048){await reader.cancel();return json('Summary too large',413);}chunks.push(part.value);}
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      body=new TextDecoder().decode(bytes);
      try{identity=await verifyDevice(request,body);validateReport(JSON.parse(body));}catch{return json('A valid signed device summary is required.',401);}
      const day=new Date().toISOString().slice(0,10);
      const budget=await env.DB.prepare('INSERT INTO device_upload_budget(identity_hash,day,attempts) VALUES (?,?,1) ON CONFLICT(identity_hash,day) DO UPDATE SET attempts=attempts+1 WHERE attempts<3 RETURNING attempts').bind(identity,day).first();
      if(!budget)return json('Daily upload limit reached. Try tomorrow.',429);
    }else if(!publicCalculator){
      if(!env.CF_ACCESS_TEAM||!env.CF_ACCESS_AUD)return json('Cloudflare Access setup is required before this app can be used.',503);
      try{identity=await accessIdentity(request,env);}catch{return json('Please sign in through Cloudflare Access.',401);}
    }
    if(url.pathname.startsWith('/api/')){
      const headers=new Headers(request.headers);
      // Discard any caller-supplied legacy identity. Only a verified Access subject is used.
      headers.delete('oai-authenticated-user-email');headers.set('oai-authenticated-user-id',identity);
      return existingServer.fetch(new Request(request,{headers,...(body!==undefined?{body}:{})}),{...env,BUCKET:env.DB?new D1Bucket(env.DB):undefined},ctx);
    }
    if(!['GET','HEAD'].includes(request.method))return json('Method not allowed',405);
    const path=url.pathname;
    // Let Pages resolve its own index document. Fetching /index.html explicitly
    // makes Pages redirect to /, which would otherwise create a redirect loop.
    const asset=await env.ASSETS.fetch(request);
    const headers=new Headers(asset.headers);
    headers.set('cache-control',path==='/sw.js'?'no-cache':'private, no-cache');
    headers.set('x-content-type-options','nosniff');headers.set('referrer-policy','same-origin');
    headers.set('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
    if(path==='/sw.js')headers.set('service-worker-allowed','/');
    return new Response(asset.body,{status:asset.status,headers});
  }
};
