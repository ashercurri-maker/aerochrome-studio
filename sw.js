// Offline support: keeps a copy of the app so it opens without internet.
// Bump VERSION whenever any file below changes.
const VERSION = "aero-v12";
const FILES = ["./", "index.html", "app.js", "aero.js", "engine.js", "manifest.webmanifest",
  "vendor/jpeg-encoder.js", "vendor/libraw/index.js", "vendor/libraw/worker.js", "vendor/libraw/libraw.js", "vendor/libraw/libraw.wasm",
  "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];
self.addEventListener("install", (e) => {
  // cache: "no-cache" so a new version never picks up stale copies from the browser's HTTP cache
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "no-cache" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (so updates show up straight away), cached copy when offline.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request.url, { cache: "no-cache" }).then((r) => {   // always check the server for a newer file
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
