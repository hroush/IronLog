// Iron Log service worker. Built by tools/build.py - edit this template, not docs/.
// Network first, so updates arrive on the next open; the saved copy is used
// when there is no signal or the network gives something that isn't the app.
const PREFIX = "ironlog-__BUILD__-";      // all sites on one address share caches
const CACHE = PREFIX + "1";
const PAGE = new URL("./index.html", self.location).href;
const ASSETS = ["manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png"]
  .map(p => new URL("./" + p, self.location).href);
const MARKER = "<!--iron-log-app-end-->";
const TIMEOUT_MS = 3000;

// Only a complete copy of the app is kept: not an error page, a wifi sign-in
// page or half a download.
async function fetchPage(){
  const res = await fetch(PAGE, { cache: "no-cache" });
  if(!res.ok) throw new Error("bad response");
  const text = await res.clone().text();
  if(!text.trimEnd().endsWith(MARKER)) throw new Error("not the app");
  await (await caches.open(CACHE)).put(PAGE, res.clone());
  return res;
}

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    await fetchPage();
    await (await caches.open(CACHE)).addAll(ASSETS);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith(PREFIX) && n !== CACHE).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

async function page(){
  const cached = await (await caches.open(CACHE)).match(PAGE);
  const fresh = fetchPage();
  if(!cached) return fresh;
  fresh.catch(() => {});
  const slow = new Promise(resolve => setTimeout(() => resolve(cached), TIMEOUT_MS));
  return Promise.race([fresh.catch(() => cached), slow]);
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if(req.method !== "GET") return;
  const url = req.url.split(/[?#]/)[0];
  if(req.mode === "navigate"){ e.respondWith(page()); return; }
  if(ASSETS.includes(url)){
    e.respondWith(caches.open(CACHE).then(async c => {
      try{
        const res = await fetch(req, { cache: "no-cache" });
        if(res.ok){ await c.put(url, res.clone()); return res; }
      }catch(err){}
      return (await c.match(url)) || Response.error();
    }));
  }
});
