const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
let signingKey;
async function storedKey(){
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('color-ledger',1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('state'))r.result.createObjectStore('state');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  try{
    const saved=await new Promise((resolve,reject)=>{const tx=db.transaction('state','readonly'),r=tx.objectStore('state').get('upload-key');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    if(saved)return saved;
    const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const value=await crypto.subtle.exportKey('jwk',pair.privateKey);
    await new Promise((resolve,reject)=>{const tx=db.transaction('state','readwrite');tx.objectStore('state').put(value,'upload-key');tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);});
    return value;
  }finally{db.close();}
}
export async function signedUploadHeaders(body){
  if(!signingKey)signingKey=storedKey().catch(error=>{signingKey=null;throw error;});
  const jwk=await signingKey,publicJwk={kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y};
  const privateKey=await crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const stamp=String(Date.now());
  const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,new TextEncoder().encode(stamp+'\n'+body));
  return {'Content-Type':'application/json','x-color-ledger-time':stamp,'x-color-ledger-key':b64(new TextEncoder().encode(JSON.stringify(publicJwk))),'x-color-ledger-signature':b64(new Uint8Array(signature))};
}
