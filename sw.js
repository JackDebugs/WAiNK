// Dzięki temu aplikacja działa bez internetu. Po zmianie plików podbij numer wersji.
const V = 'lowca-1', F = ['./', 'index.html', 'styl.css', 'app.js', 'worker.js', 'auta.txt', 'manifest.webmanifest', 'icon.png', 'lib/transformers.min.js', 'lib/ort-wasm-simd-threaded.jsep.mjs', 'lib/ort-wasm-simd-threaded.jsep.wasm'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(F)).then(() => skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('lowca-') && x !== V).map(x => caches.delete(x)))).then(() => clients.claim())));
// Te nagłówki pozwalają modelowi AI używać kilku rdzeni procesora.
const iso = r => { if (!r || !r.body) return r; const h = new Headers(r.headers); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h }); };
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const big = e.request.url.includes('/lib/');
  e.respondWith(caches.open(V).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true }); if (big && hit) return iso(hit);
    try { const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return iso(r); } catch (x) { if (hit) return iso(hit); throw x; }
  }));
});
