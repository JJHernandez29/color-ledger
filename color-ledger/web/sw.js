const CACHE = 'color-ledger-v3';
const FILES = ['/app.js','/core.js','/db.js','/sync-policy.js','/shelf.js','/style.css','/manifest.webmanifest','/icon.svg','/apple-touch-icon.png','/offline.html'];
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  // Pages redirects .html URLs. Fetch the root directly, then store it last
  // under a private cache key so a partial install cannot report readiness.
  for(const path of FILES){
    const shell=path==='/offline.html';
    const response=await fetch(shell?'/':path,{redirect:'error',cache:'reload'});
    if(!response.ok || (shell && !(await response.clone().text()).includes('id="picker-dialog"')))throw new Error('Offline setup failed');
    await cache.put(path,response);
  }
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{await self.clients.claim();})()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(url.origin!==self.location.origin||event.request.method!=='GET')return;
  // APIs and platform authentication always use the network; client data is never cached here.
  if(url.pathname.startsWith('/api/')||url.pathname.includes('signin')||url.pathname.includes('signout')||url.pathname.includes('callback'))return;
  if(event.request.mode==='navigate'&&['/','/offline','/offline.html'].includes(url.pathname)){
    event.respondWith(caches.open(CACHE).then(async c=>(await c.match('/offline.html'))||fetch(event.request)));return;
  }
  if(FILES.includes(url.pathname))event.respondWith(caches.open(CACHE).then(async c=>(await c.match(url.pathname))||fetch(event.request)));
});
