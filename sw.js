const CACHE = "sq-v2";
const SHELL = ["./", "index.html", "app.js", "classify.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
  "vendor/jspdf.umd.min.js", "vendor/tesseract.min.js", "vendor/worker.min.js", "vendor/core.p1", "vendor/core.p2", "vendor/ara.traineddata.gz"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  })));
});
