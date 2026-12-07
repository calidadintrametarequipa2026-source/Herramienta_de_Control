// App del celular: guarda la página para que abra rápido y muestre algo aunque falle la red.
// Los datos nunca se guardan aquí: siempre vienen del servidor (/api).
const CACHE = "intramet-v2";
const SHELL = ["./", "claude-runtime.js", "manifest.webmanifest", "icon-192.png", "logo-intramet.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.includes("/api/")) return;
  // Primero la red (siempre la versión más nueva); si no hay conexión, la copia guardada.
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request).then(r => r || caches.match("./"))));
});
