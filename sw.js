const C='doxa-v5';
const FILES=['./','index.html','privacy.html','terms.html','delete-account.html','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png','scene3d.js','icons/monogram.png'];
/* same-site files plus the Firebase scripts, fonts and QR script the app loads, so the app can open offline */
const keep=u=>u.origin===location.origin||/(^|\.)gstatic\.com$|^cdn\.jsdelivr\.net$|^fonts\.googleapis\.com$/.test(u.hostname)&&!/firestore|identitytoolkit|securetoken/.test(u.hostname);
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>Promise.all(FILES.map(f=>c.add(f).catch(()=>{})))));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>clients.claim()))});
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET'||!keep(new URL(r.url)))return;
e.respondWith(fetch(r).then(res=>{if(res.ok||res.type==='opaque'){const cp=res.clone();caches.open(C).then(c=>c.put(r,cp))}return res}).catch(()=>caches.match(r).then(m=>m||(r.mode==='navigate'?caches.match('index.html'):Response.error()))))});
