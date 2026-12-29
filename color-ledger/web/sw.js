const CACHE = 'color-ledger-v2';
const FILES = ['/offline.html','/app.js','/core.js','/db.js','/sync-policy.js','/shelf.js','/style.css','/manifest.webmanifest','/icon.svg','/apple-touch-icon.png'];
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  // Explicit offline shell: do not cache a sign-in page returned by a platform redirect.
  for(const path of FILES){const response=await fetch(path,{redirect:'error',cache:'reload'});if(!response.ok)throw new Error('Offline setup failed');await cache.put(path,response);}
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{await self.clients.claim();})()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(url.origin!==self.location.origin||event.request.method!=='GET')return;
  // APIs and platform authentication always use the network; client data is never cached here.
  if(url.pathname.startsWith('/api/')||url.pathname.includes('signin')||url.pathname.includes('signout')||url.pathname.includes('callback'))return;
  if(event.request.mode==='navigate'&&(url.pathname==='/'||url.pathname==='/offline.html')){
    event.respondWith(caches.open(CACHE).then(async c=>(await c.match('/offline.html'))||fetch(event.request)));return;
  }
  if(FILES.includes(url.pathname))event.respondWith(caches.open(CACHE).then(async c=>(await c.match(url.pathname))||fetch(event.request)));
});
