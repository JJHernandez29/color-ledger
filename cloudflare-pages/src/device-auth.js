const encode = value => new TextEncoder().encode(value);
const from64 = value => Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
export async function verifyDevice(request,body,now=Date.now()) {
  const stamp=request.headers.get('x-color-ledger-time')||'', keyHeader=request.headers.get('x-color-ledger-key')||'', signature=request.headers.get('x-color-ledger-signature')||'';
  if(!/^\d{13}$/.test(stamp)||Math.abs(now-Number(stamp))>5*60000||keyHeader.length>512||signature.length>100)throw new Error('Invalid device signature');
  const jwk=JSON.parse(new TextDecoder().decode(from64(keyHeader)));
  if(Object.keys(jwk).sort().join(',')!=='crv,kty,x,y'||jwk.kty!=='EC'||jwk.crv!=='P-256'||
    !/^[A-Za-z0-9_-]{43}$/.test(jwk.x)||!/^[A-Za-z0-9_-]{43}$/.test(jwk.y))throw new Error('Invalid public key');
  const publicKey=await crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,from64(signature),encode(stamp+'\n'+body)))throw new Error('Invalid device signature');
  const digest=await crypto.subtle.digest('SHA-256',encode(JSON.stringify({kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y})));
  return 'device:'+Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,'0')).join('');
}
